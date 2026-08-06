/**
 * S6-10 / R18: 会議音声(タップ出力 16kHz mono PCM16)の自動録音。
 * userData/recordings に10分単位のWAVで保存し、合計が上限を超えたら古い順に削除する。
 * 実地の不具合音声をそのまま回帰テスト素材にするための仕組み。
 */

import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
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
  private fd: number | null = null
  private dataBytes = 0
  private chunkStartedAt = 0
  private lastHeaderPatchedAt = 0
  private currentPath = ''
  private chunkSequence = 0

  constructor(
    private dir: string,
    private opts: RecorderOptions,
    private basenamePrefix?: string
  ) {
    mkdirSync(dir, { recursive: true })
  }

  push(pcm: Buffer): void {
    try {
      const now = Date.now()
      if (this.fd === null || now - this.chunkStartedAt >= this.opts.chunkMs) {
        this.rotate(now)
      }
      if (this.fd === null) return
      writeSync(this.fd, pcm)
      this.dataBytes += pcm.byteLength
      if (shouldPatchHeader(this.lastHeaderPatchedAt, now)) {
        this.patchHeader()
        this.lastHeaderPatchedAt = now
      }
    } catch {
      // 録音は補助機能。失敗してもパイプラインを止めない
      this.closeQuietly()
    }
  }

  stop(): void {
    this.finalizeChunk()
  }

  private rotate(nowMs: number): void {
    this.finalizeChunk()
    this.chunkSequence++
    const prefix = this.basenamePrefix ?? meetingStamp(new Date())
    const part = this.chunkSequence === 1 ? '' : `-part${pad2(this.chunkSequence)}`
    const name = `${prefix}${part}.wav`
    this.currentPath = join(this.dir, name)
    this.fd = openSync(this.currentPath, 'w')
    this.dataBytes = 0
    this.chunkStartedAt = nowMs
    this.lastHeaderPatchedAt = nowMs
    writeSync(this.fd, buildWavHeader(0, this.opts.sampleRate)) // サイズは確定時にpatch
    this.prune()
  }

  private finalizeChunk(): void {
    if (this.fd === null) return
    try {
      this.patchHeader()
    } catch {
      // ヘッダ未確定でもrawとしては読める
    }
    this.closeQuietly()
  }

  private patchHeader(): void {
    if (this.fd === null) return
    const header = buildWavHeader(this.dataBytes, this.opts.sampleRate)
    writeSync(this.fd, header, 0, WAV_HEADER_BYTES, 0)
  }

  private closeQuietly(): void {
    if (this.fd !== null) {
      try {
        closeSync(this.fd)
      } catch {
        // already closed
      }
      this.fd = null
    }
  }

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
