import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { appRoot } from '../paths'

export const AEC_FRAME_BYTES = 1_600 // 16 kHz mono PCM16, 50 ms
const PACKET_HEADER_BYTES = 16
const OUTPUT_PACKET_BYTES = PACKET_HEADER_BYTES + AEC_FRAME_BYTES
const INPUT_MAGIC = Buffer.from('JAE1')
const OUTPUT_MAGIC = Buffer.from('JAO1')

interface PendingCapture {
  raw: Buffer
  atMs: number
  sent: boolean
  timer: ReturnType<typeof setTimeout>
}

export interface AcousticEchoOptions {
  helperPath?: string
  maxLatencyMs?: number
  maxReferenceSkewMs?: number
  restartDelayMs?: number
  readyTimeoutMs?: number
  onFrame(processed: ArrayBuffer, raw: ArrayBuffer): void
  onMessage?(message: string): void
}

export interface AcousticEchoCounters {
  remoteInput: number
  remoteActive: number
  micInput: number
  rawMicActive: number
  processed: number
  processedActive: number
  rawFallback: number
  lateOrInvalid: number
  remoteMeanRms: number
  rawMicMeanRms: number
  processedMeanRms: number
}

/**
 * Listen/me専用のWebRTC AEC3 session。raw mic 1 frameにつきprocessedまたはraw fallbackを
 * 必ず一度だけ返す。system tap/mic captureの所有権は持たず、子の死で両captureを止めない。
 */
export class AcousticEchoSession {
  private readonly helperPath: string
  private readonly maxLatencyMs: number
  private readonly maxReferenceSkewMs: number
  private readonly restartDelayMs: number
  private readonly readyTimeoutMs: number
  private readonly onFrame: AcousticEchoOptions['onFrame']
  private readonly onMessage?: AcousticEchoOptions['onMessage']
  private child: ChildProcessWithoutNullStreams | null = null
  private active = false
  private ready = false
  private generation = 0
  private sequence = 0n
  private stdoutCarry = Buffer.alloc(0)
  private stderrCarry = ''
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private terminationTimers = new Map<ChildProcessWithoutNullStreams, ReturnType<typeof setTimeout>>()
  private outageNotified = false
  private remoteFrames: Array<{ atMs: number; pcm: Buffer }> = []
  private pending = new Map<bigint, PendingCapture>()
  private counts: AcousticEchoCounters = {
    remoteInput: 0,
    remoteActive: 0,
    micInput: 0,
    rawMicActive: 0,
    processed: 0,
    processedActive: 0,
    rawFallback: 0,
    lateOrInvalid: 0,
    remoteMeanRms: 0,
    rawMicMeanRms: 0,
    processedMeanRms: 0
  }
  private remoteRmsSum = 0
  private rawMicRmsSum = 0
  private processedRmsSum = 0

  constructor(options: AcousticEchoOptions) {
    this.helperPath = options.helperPath ?? join(appRoot, 'vendor/bin/audio-aec')
    this.maxLatencyMs = options.maxLatencyMs ?? 200
    this.maxReferenceSkewMs = options.maxReferenceSkewMs ?? 250
    this.restartDelayMs = options.restartDelayMs ?? 1_000
    this.readyTimeoutMs = options.readyTimeoutMs ?? 1_000
    this.onFrame = options.onFrame
    this.onMessage = options.onMessage
  }

  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    this.remoteFrames = []
    if (active) {
      this.launch()
    } else {
      this.stopChild(true)
    }
  }

  pushRemote(frame: Buffer | ArrayBuffer, atMs = Date.now()): void {
    if (!this.active) return
    const pcm = toFrameBuffer(frame)
    if (!pcm) return
    this.counts.remoteInput += 1
    const rms = pcmRms(pcm)
    this.remoteRmsSum += rms
    if (isSpeechLevel(rms)) this.counts.remoteActive += 1
    this.remoteFrames.push({ atMs, pcm })
    while (this.remoteFrames.length > 20) this.remoteFrames.shift()
  }

  pushMic(frame: Buffer | ArrayBuffer, atMs = Date.now()): void {
    const raw = toFrameBuffer(frame)
    if (!raw) return
    this.counts.micInput += 1
    const rms = pcmRms(raw)
    this.rawMicRmsSum += rms
    if (isSpeechLevel(rms)) this.counts.rawMicActive += 1
    if (!this.active) {
      this.deliver(raw, raw, false)
      return
    }
    if (!this.child) this.launch()
    const seq = this.sequence++
    const timer = setTimeout(() => this.fallback(seq), this.maxLatencyMs)
    this.pending.set(seq, { raw, atMs, sent: false, timer })
    if (this.ready) this.send(seq)
  }

  counters(): AcousticEchoCounters {
    return {
      ...this.counts,
      remoteMeanRms: meanRms(this.remoteRmsSum, this.counts.remoteInput),
      rawMicMeanRms: meanRms(this.rawMicRmsSum, this.counts.micInput),
      processedMeanRms: meanRms(this.processedRmsSum, this.counts.processed)
    }
  }

  stop(): void {
    this.active = false
    this.remoteFrames = []
    this.stopChild(true)
  }

  private launch(): void {
    if (!this.active || this.child || this.restartTimer) return
    const generation = ++this.generation
    const proc = spawn(this.helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = proc
    this.ready = false
    this.stdoutCarry = Buffer.alloc(0)
    this.stderrCarry = ''

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== proc || generation !== this.generation) return
      this.stdoutCarry = this.stdoutCarry.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.stdoutCarry, chunk])
      while (this.stdoutCarry.length >= OUTPUT_PACKET_BYTES) {
        const packet = this.stdoutCarry.subarray(0, OUTPUT_PACKET_BYTES)
        this.stdoutCarry = Buffer.from(this.stdoutCarry.subarray(OUTPUT_PACKET_BYTES))
        this.inspectOutput(packet, generation)
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      if (this.child !== proc || generation !== this.generation) return
      this.stderrCarry += chunk
      const lines = this.stderrCarry.split('\n')
      this.stderrCarry = lines.pop() ?? ''
      for (const line of lines) this.inspectStatus(line, generation)
    })
    const closed = (reason: string): void => {
      if (this.child !== proc || generation !== this.generation) return
      if (this.stderrCarry.length > 0) this.inspectStatus(this.stderrCarry, generation)
      this.child = null
      this.ready = false
      this.clearReadyTimer()
      this.clearTerminationTimer(proc)
      this.fallbackAll()
      if (!this.active) return
      if (!this.outageNotified) {
        this.outageNotified = true
        this.onMessage?.(`音響エコー抑制を再起動しています(${reason})。その間も文字起こしは継続します`)
      }
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null
        this.launch()
      }, this.restartDelayMs)
    }
    proc.on('error', (error) => closed(error.message))
    proc.on('close', (code, signal) => {
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      closed(reason)
    })
    this.clearReadyTimer()
    this.readyTimer = setTimeout(() => {
      if (this.child !== proc || generation !== this.generation || this.ready) return
      this.onMessage?.('音響エコー抑制の起動が応答しないため再起動します。文字起こしは継続します')
      this.terminate(proc)
    }, this.readyTimeoutMs)
  }

  private inspectStatus(line: string, generation: number): void {
    if (line.trim().length === 0 || generation !== this.generation) return
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value !== 'object' || value === null || !('ok' in value)) throw new Error('shape')
      if (value.ok === true && 'protocol' in value && value.protocol === 'jido.audio-aec.protocol.v1') {
        this.ready = true
        this.clearReadyTimer()
        if (this.outageNotified) this.onMessage?.('音響エコー抑制が回復しました')
        this.outageNotified = false
        for (const seq of this.pending.keys()) this.send(seq)
      } else if (value.ok === false) {
        if (this.child) this.terminate(this.child)
      }
    } catch {
      if (this.child) this.terminate(this.child)
    }
  }

  private send(seq: bigint): void {
    const pending = this.pending.get(seq)
    const child = this.child
    if (!pending || pending.sent || !child || !this.ready) return
    pending.sent = true
    const header = Buffer.alloc(PACKET_HEADER_BYTES)
    INPUT_MAGIC.copy(header, 0)
    header.writeUInt32LE(this.generation, 4)
    header.writeBigUInt64LE(seq, 8)
    const remote = this.closestRemote(pending.atMs) ?? Buffer.alloc(AEC_FRAME_BYTES)
    try {
      child.stdin.write(Buffer.concat([header, remote, pending.raw]))
    } catch {
      this.fallback(seq)
    }
  }

  private closestRemote(atMs: number): Buffer | null {
    let closest: { atMs: number; pcm: Buffer } | null = null
    let skew = Number.POSITIVE_INFINITY
    for (const frame of this.remoteFrames) {
      const nextSkew = Math.abs(frame.atMs - atMs)
      if (nextSkew < skew) {
        closest = frame
        skew = nextSkew
      }
    }
    return closest && skew <= this.maxReferenceSkewMs ? closest.pcm : null
  }

  private inspectOutput(packet: Buffer, generation: number): void {
    if (!packet.subarray(0, 4).equals(OUTPUT_MAGIC)) {
      this.counts.lateOrInvalid += 1
      if (this.child) this.terminate(this.child)
      return
    }
    const packetGeneration = packet.readUInt32LE(4)
    const seq = packet.readBigUInt64LE(8)
    if (packetGeneration !== generation || generation !== this.generation) {
      this.counts.lateOrInvalid += 1
      return
    }
    const pending = this.pending.get(seq)
    if (!pending) {
      this.counts.lateOrInvalid += 1
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(seq)
    const processed = Buffer.from(packet.subarray(PACKET_HEADER_BYTES))
    this.deliver(processed, pending.raw, true)
  }

  private fallback(seq: bigint): void {
    const pending = this.pending.get(seq)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(seq)
    this.deliver(pending.raw, pending.raw, false)
    // ready後に応答しないhelperをraw fallbackのまま永久放置しない。
    if (this.active && this.child) this.terminate(this.child)
  }

  private fallbackAll(): void {
    for (const seq of [...this.pending.keys()]) this.fallback(seq)
  }

  private deliver(processed: Buffer, raw: Buffer, processedByAec: boolean): void {
    if (processedByAec) {
      this.counts.processed += 1
      const rms = pcmRms(processed)
      this.processedRmsSum += rms
      if (isSpeechLevel(rms)) this.counts.processedActive += 1
    }
    else this.counts.rawFallback += 1
    this.onFrame(toArrayBuffer(processed), toArrayBuffer(raw))
  }

  private stopChild(fallbackPending: boolean): void {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    if (fallbackPending) this.fallbackAll()
    const proc = this.child
    this.child = null
    this.ready = false
    this.clearReadyTimer()
    this.generation += 1
    if (!proc) return
    this.terminate(proc)
  }

  private terminate(proc: ChildProcessWithoutNullStreams): void {
    if (this.terminationTimers.has(proc)) return
    proc.stdin.end()
    proc.kill('SIGTERM')
    const timer = setTimeout(() => proc.kill('SIGKILL'), 100)
    this.terminationTimers.set(proc, timer)
    proc.once('close', () => this.clearTerminationTimer(proc))
  }

  private clearTerminationTimer(proc: ChildProcessWithoutNullStreams): void {
    const timer = this.terminationTimers.get(proc)
    if (timer) clearTimeout(timer)
    this.terminationTimers.delete(proc)
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.readyTimer = null
  }
}

// ListenのSTT入力はこの後6倍され、VAD floor=500。AEC観測は生PCMなので約500/6。
const ACTIVE_RMS_FLOOR = 80

function pcmRms(frame: Buffer): number {
  let sumSquares = 0
  for (let offset = 0; offset < frame.length; offset += 2) {
    const sample = frame.readInt16LE(offset)
    sumSquares += sample * sample
  }
  return Math.sqrt(sumSquares / (frame.length / 2))
}

function isSpeechLevel(rms: number): boolean {
  return rms >= ACTIVE_RMS_FLOOR
}

function meanRms(sum: number, count: number): number {
  return count === 0 ? 0 : Math.round(sum / count)
}

function toFrameBuffer(frame: Buffer | ArrayBuffer): Buffer | null {
  const buffer = Buffer.isBuffer(frame) ? Buffer.from(frame) : Buffer.from(frame.slice(0))
  return buffer.length === AEC_FRAME_BYTES ? buffer : null
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}
