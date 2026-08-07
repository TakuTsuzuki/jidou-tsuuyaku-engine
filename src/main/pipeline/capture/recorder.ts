/**
 * S6-10(改) / R18: 会議音声(タップ出力 16kHz mono PCM16)の自動録音。
 * userData/recordings に10分単位のWAVで保存し、合計が上限を超えたら古い順に削除する。
 * 実地の不具合音声をそのまま回帰テスト素材にするための仕組み。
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
  maxTotalBytes: number
  chunkMs: number
  sampleRate: number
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
    private basenamePrefix?: string
  ) {
    mkdirSync(dir, { recursive: true })
  }

  /** ホットパスから呼ばれる。同期I/Oを行わず、キューに積むだけで即返る。 */
  push(pcm: Buffer): void {
    if (this.broken) return
    const now = Date.now() // fake-timer下のテストとローテーション判定のため積んだ時点で採取
    this.chain = this.chain
      .then(() => this.write(pcm, now))
      .catch(() => {
        // 録音は補助機能。失敗してもパイプラインを止めない
        this.broken = true
        return this.closeQuietly()
      })
  }

  /** キューをflushしてWAVを確定する。呼び出し側はawait可能(テスト・終了処理)。 */
  stop(): Promise<void> {
    this.chain = this.chain.then(() => this.finalizeChunk()).catch(() => this.closeQuietly())
    return this.chain
  }

  private async write(pcm: Buffer, now: number): Promise<void> {
    if (this.handle === null || now - this.chunkStartedAt >= this.opts.chunkMs) {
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
    this.prune()
  }

  private async finalizeChunk(): Promise<void> {
    if (this.handle === null) return
    try {
      await this.patchHeader()
    } catch {
      // ヘッダ未確定でもrawとしては読める
    }
    await this.closeQuietly()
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
