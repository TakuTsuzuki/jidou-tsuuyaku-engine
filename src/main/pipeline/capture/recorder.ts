/**
 * S6-10 / R18: 会議音声(タップ出力 16kHz mono PCM16)の自動録音。
 * userData/recordings に10分単位のWAVで保存し、合計が上限を超えたら古い順に削除する。
 * 実地の不具合音声をそのまま回帰テスト素材にするための仕組み。
 */

import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'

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

/** 44バイトのWAVヘッダ(PCM16 mono)。dataBytesは後からpatchWavSizesで確定できる */
export function buildWavHeader(dataBytes: number, sampleRate: number): Buffer {
  const b = Buffer.alloc(44)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + dataBytes, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20) // PCM
  b.writeUInt16LE(1, 22) // mono
  b.writeUInt32LE(sampleRate, 24)
  b.writeUInt32LE(sampleRate * 2, 28) // byte rate
  b.writeUInt16LE(2, 32) // block align
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(dataBytes, 40)
  return b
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
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    this.chunkSequence++
    const fallbackPrefix = `meeting-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    const prefix = this.basenamePrefix ?? fallbackPrefix
    const part = this.chunkSequence === 1 ? '' : `-part${pad(this.chunkSequence)}`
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
    writeSync(this.fd, header, 0, 44, 0)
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
