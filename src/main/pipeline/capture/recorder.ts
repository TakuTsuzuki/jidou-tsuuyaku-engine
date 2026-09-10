/**
 * S6-10(v2) / R18 / S35-8: 会議音声(PCM16 mono)のチャンネル録音器。
 * 10分単位のWAVでローテーション保存する。S35-8では会議フォルダ `sessions/<stamp>/audio/`
 * の3ch(remote/mic/ai-live)が使い、掃除なし(maxTotalBytes=Infinity)+開閉フックで
 * audio.jsonl(S35-4)と連携する。旧userData/recordingsの1GBローリング用途は廃止。
 *
 * v4: 書き込みは直列Promiseチェーンの非同期キュー(fs/promises)。
 * 旧実装のwriteSyncはSTT投入経路より前の同期I/Oで、遅いディスクでタップ→STTが
 * 詰まる構造だった(R21/D6)。録音は補助機能であり、失敗してもパイプラインを止めない。
 */

import { readdirSync, statSync, unlinkSync, mkdirSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { buildWavHeader, WAV_HEADER_BYTES } from '@shared/wav'
import { meetingStamp, pad2 } from '@shared/stamp'

export interface RecorderOptions {
  /** Infinity=掃除しない(S35-8: 会議フォルダ内では他chのWAVを消してはならない) */
  maxTotalBytes: number
  chunkMs: number
  sampleRate: number
  /**
   * S35-4: チャンク内の**正方向の累積ドリフト**(壁時計経過−書き込み済み音声尺)が
   * これを超えたら新チャンクへ切り、startMsを実時刻へ再アンカーする。
   * WAVは受領フレームを詰めて書くため、供給途絶をまたぐと「会議相対ms→チャンク内
   * オフセット」の写像が途絶ぶんずつ累積でずれる(単発の長い途絶だけでなく、
   * live AI音声の文間ポーズのような**閾値未満の途絶の累積**も同じクラス=DBレビュー指摘)。
   * 逆方向(音声尺>壁時計=liveバーストの先行供給)は再生側が連続排水する限り
   * 写像が正しいので**切らない**(片側判定)。省略時=切らない(連続録音用)
   */
  maxDriftMs?: number
}

/**
 * S35-4/S35-8: チャンクの開閉をaudio.jsonlへ連携するためのフック。
 * open=WAVヘッダ書き込み直後(atMs=チャンク先頭フレームの押し込み時刻・壁時計)、
 * close=ヘッダ確定+close後(durationMs=dataBytesから算出した実尺)。
 * 書き込みエラーでの異常クローズはcloseフックを呼ばない=open行のみが中断の印として残る
 */
export interface RecorderChunkHooks {
  onChunkOpen?(path: string, atMs: number): void
  onChunkClose?(path: string, durationMs: number): void
  /**
   * S52-15: 書き込み失敗で録音器が恒久停止(broken)へ遷移した瞬間に1回だけ呼ぶ。
   * 明示オプトインした録音が無言で消えるのを防ぐため、呼び側はユーザー通知へ配線する
   * (録音は補助機能なのでパイプラインは止めない、という既存設計は変えない)
   */
  onBroken?(error: unknown): void
}

const HEADER_PATCH_INTERVAL_MS = 5_000

/** S6-10: 前回更新から5秒以上ならクラッシュ耐性用ヘッダ更新を行う。 */
export function shouldPatchHeader(lastMs: number, nowMs: number): boolean {
  return nowMs - lastMs >= HEADER_PATCH_INTERVAL_MS
}

export interface PrunableFile {
  path: string
  bytes: number
  mtimeMs: number
}

/** 合計が上限に収まるまで、古い順に削除対象を選ぶ(純関数・テスト対象) */
export function selectPrunable(files: PrunableFile[], maxTotalBytes: number): string[] {
  const sorted = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs)
  let total = sorted.reduce((sum, f) => sum + f.bytes, 0)
  const prune: string[] = []
  for (const f of sorted) {
    if (total <= maxTotalBytes) break
    prune.push(f.path)
    total -= f.bytes
  }
  return prune
}

export class MeetingRecorder {
  private chain: Promise<void> = Promise.resolve()
  private handle: FileHandle | null = null
  private dataBytes = 0
  private chunkStartedAt = 0
  private lastHeaderPatchedAt = 0
  private currentPath = ''
  private chunkSequence = 0
  private broken = false

  constructor(
    private dir: string,
    private opts: RecorderOptions,
    private basenamePrefix?: string,
    private hooks?: RecorderChunkHooks
  ) {
    mkdirSync(dir, { recursive: true })
  }

  /** ホットパスから呼ばれる。同期I/Oを行わず、キューに積むだけで即返る。 */
  push(pcm: Buffer): void {
    if (this.broken) return
    const now = Date.now() // fake-timer下のテストとローテーション判定のため積んだ時点で採取
    this.chain = this.chain
      .then(() => this.write(pcm, now))
      .catch((error) => {
        // 録音は補助機能。失敗してもパイプラインを止めない
        if (!this.broken) {
          this.broken = true
          this.hooks?.onBroken?.(error)
        }
        return this.closeQuietly()
      })
  }

  /** キューをflushしてWAVを確定する。呼び出し側はawait可能(テスト・終了処理)。 */
  stop(): Promise<void> {
    this.chain = this.chain.then(() => this.finalizeChunk()).catch(() => this.closeQuietly())
    return this.chain
  }

  private async write(pcm: Buffer, now: number): Promise<void> {
    // Frames already queued when an earlier write failed must not reopen recording.
    if (this.broken) return
    // 正方向ドリフト=壁時計経過が書き込み済み音声尺を追い越したぶん(=再生に入った無音)
    const writtenMs = (this.dataBytes / (this.opts.sampleRate * 2)) * 1000
    const driftExceeded =
      this.opts.maxDriftMs !== undefined &&
      this.handle !== null &&
      now - this.chunkStartedAt - writtenMs > this.opts.maxDriftMs
    if (this.handle === null || now - this.chunkStartedAt >= this.opts.chunkMs || driftExceeded) {
      await this.rotate(now)
    }
    if (this.handle === null) return
    await this.handle.write(pcm, 0, pcm.byteLength, WAV_HEADER_BYTES + this.dataBytes)
    this.dataBytes += pcm.byteLength
    if (shouldPatchHeader(this.lastHeaderPatchedAt, now)) {
      await this.patchHeader()
      this.lastHeaderPatchedAt = now
    }
  }

  private async rotate(nowMs: number): Promise<void> {
    await this.finalizeChunk()
    this.chunkSequence++
    const prefix = this.basenamePrefix ?? meetingStamp(new Date())
    const part = this.chunkSequence === 1 ? '' : `-part${pad2(this.chunkSequence)}`
    this.currentPath = join(this.dir, `${prefix}${part}.wav`)
    this.handle = await open(this.currentPath, 'w')
    this.dataBytes = 0
    this.chunkStartedAt = nowMs
    this.lastHeaderPatchedAt = nowMs
    const header = buildWavHeader(0, this.opts.sampleRate) // サイズは確定時にpatch
    await this.handle.write(header, 0, WAV_HEADER_BYTES, 0)
    this.hooks?.onChunkOpen?.(this.currentPath, nowMs)
    this.prune()
  }

  private async finalizeChunk(): Promise<void> {
    if (this.handle === null) return
    const path = this.currentPath
    const durationMs = Math.round((this.dataBytes / (this.opts.sampleRate * 2)) * 1000)
    try {
      await this.patchHeader()
    } catch {
      // ヘッダ未確定でもrawとしては読める
    }
    await this.closeQuietly()
    this.hooks?.onChunkClose?.(path, durationMs)
  }

  private async patchHeader(): Promise<void> {
    if (this.handle === null) return
    const header = buildWavHeader(this.dataBytes, this.opts.sampleRate)
    await this.handle.write(header, 0, WAV_HEADER_BYTES, 0)
  }

  private async closeQuietly(): Promise<void> {
    const handle = this.handle
    this.handle = null
    if (handle) {
      try {
        await handle.close()
      } catch {
        // already closed
      }
    }
  }

  /** ローテーション時(10分に1回)のみ実行。掃除の失敗は無害 */
  private prune(): void {
    // S35-8: 会議フォルダ録音は上限なし(=掃除なし)。他チャンネルのWAVが同居する
    // ディレクトリでmtime順の削除を走らせてはならない(保持はS35-9の保持ポリシーが持つ)
    if (this.opts.maxTotalBytes === Infinity) return
    try {
      const files: PrunableFile[] = readdirSync(this.dir)
        .filter((f) => f.endsWith('.wav') && join(this.dir, f) !== this.currentPath)
        .map((f) => {
          const p = join(this.dir, f)
          const st = statSync(p)
          return { path: p, bytes: st.size, mtimeMs: st.mtimeMs }
        })
      for (const p of selectPrunable(files, this.opts.maxTotalBytes)) {
        unlinkSync(p)
      }
    } catch {
      // 掃除の失敗は無害
    }
  }
}
