import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { appRoot } from '../paths'
import type { AudioFrameTiming } from './frameTimeline'

export const AEC_FRAME_BYTES = 1_600 // 16 kHz mono PCM16, 50 ms
const PACKET_HEADER_BYTES = 16
const OUTPUT_PACKET_BYTES = PACKET_HEADER_BYTES + AEC_FRAME_BYTES
const INPUT_MAGIC = Buffer.from('JAE1')
const OUTPUT_MAGIC = Buffer.from('JAO1')

interface PendingCapture {
  raw: Buffer
  audioTimeMs: number
  protocolGeneration: number
  referenceDeadlineMs: number
  sent: boolean
  rawReturned: boolean
  timer: ReturnType<typeof setTimeout>
  referenceTimer: ReturnType<typeof setTimeout>
  responseTimer: ReturnType<typeof setTimeout> | null
}

export interface AcousticEchoOptions {
  helperPath?: string
  maxLatencyMs?: number
  maxReferenceSkewMs?: number
  referenceWaitMs?: number
  /** Buffer render ahead of capture so room echo is causal for the native filter. */
  referenceLeadMs?: number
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
  referenceMatched: number
  referenceMissing: number
  timelineResets: number
  helperStarts: number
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
  private readonly referenceWaitMs: number
  private readonly referenceLeadMs: number
  private readonly restartDelayMs: number
  private readonly readyTimeoutMs: number
  private readonly onFrame: AcousticEchoOptions['onFrame']
  private readonly onMessage?: AcousticEchoOptions['onMessage']
  private child: ChildProcessWithoutNullStreams | null = null
  private active = false
  private ready = false
  private generation = 0
  private protocolGeneration = 1
  private sequence = 0n
  private stdoutCarry = Buffer.alloc(0)
  private stderrCarry = ''
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private terminationTimers = new Map<ChildProcessWithoutNullStreams, ReturnType<typeof setTimeout>>()
  private outageNotified = false
  private remoteFrames: Array<{ atMs: number; pcm: Buffer }> = []
  private remoteStreamGeneration: number | null = null
  private micStreamGeneration: number | null = null
  private remoteSequence = -1
  private micSequence = -1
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
    referenceMatched: 0,
    referenceMissing: 0,
    timelineResets: 0,
    helperStarts: 0,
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
    this.referenceWaitMs = options.referenceWaitMs ?? 100
    this.referenceLeadMs = options.referenceLeadMs ?? 50
    this.restartDelayMs = options.restartDelayMs ?? 1_000
    this.readyTimeoutMs = options.readyTimeoutMs ?? 1_000
    this.onFrame = options.onFrame
    this.onMessage = options.onMessage
  }

  setActive(active: boolean): void {
    if (this.active === active) return
    this.active = active
    this.remoteFrames = []
    this.remoteStreamGeneration = null
    this.micStreamGeneration = null
    this.remoteSequence = -1
    this.micSequence = -1
    this.protocolGeneration += 1
    if (active) {
      this.launch()
    } else {
      this.stopChild(true)
    }
  }

  pushRemote(frame: Buffer | ArrayBuffer, timing: AudioFrameTiming): void {
    if (!this.active) return
    const pcm = toFrameBuffer(frame)
    if (!pcm) return
    this.counts.remoteInput += 1
    const rms = pcmRms(pcm)
    this.remoteRmsSum += rms
    if (isSpeechLevel(rms)) this.counts.remoteActive += 1
    if (!this.acceptTiming('remote', timing)) {
      this.counts.lateOrInvalid += 1
      return
    }
    this.remoteFrames.push({ atMs: timing.audioTimeMs, pcm })
    while (this.remoteFrames.length > 20) this.remoteFrames.shift()
    this.flushWaitingMic()
  }

  pushMic(frame: Buffer | ArrayBuffer, timing: AudioFrameTiming): void {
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
    if (!this.acceptTiming('mic', timing)) {
      this.counts.lateOrInvalid += 1
      this.deliver(raw, raw, false)
      return
    }
    if (!this.child) this.launch()
    const seq = this.sequence++
    const timer = setTimeout(() => this.returnRawAtDeadline(seq), this.maxLatencyMs)
    const referenceDeadlineMs = Date.now() + this.referenceWaitMs
    const referenceTimer = setTimeout(() => this.send(seq, true), this.referenceWaitMs)
    this.pending.set(seq, {
      raw,
      audioTimeMs: timing.audioTimeMs,
      protocolGeneration: this.protocolGeneration,
      referenceDeadlineMs,
      sent: false,
      rawReturned: false,
      timer,
      referenceTimer,
      responseTimer: null
    })
    if (this.ready) this.send(seq, false)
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
    this.counts.helperStarts += 1
    const proc = spawn(this.helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = proc
    this.ready = false
    this.stdoutCarry = Buffer.alloc(0)
    this.stderrCarry = ''

    // Writable errors are asynchronous and escape try/catch around write(). Always
    // consume them, fence the transport, and preserve exact-one via raw fallback.
    proc.stdin.on('error', () => {
      if (this.child !== proc || generation !== this.generation) return
      this.terminate(proc)
      this.fallbackAll()
    })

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
      if (this.child !== proc || generation !== this.generation ||
          this.terminationTimers.has(proc)) return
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
    const proc = this.child
    if (line.trim().length === 0 || generation !== this.generation ||
        !proc || this.terminationTimers.has(proc)) return
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value !== 'object' || value === null || !('ok' in value)) throw new Error('shape')
      if (value.ok === true && 'protocol' in value && value.protocol === 'jido.audio-aec.protocol.v1') {
        this.ready = true
        this.clearReadyTimer()
        if (this.outageNotified) this.onMessage?.('音響エコー抑制が回復しました')
        this.outageNotified = false
        for (const seq of this.pending.keys()) this.send(seq, Date.now() >= (this.pending.get(seq)?.referenceDeadlineMs ?? 0))
      } else if (value.ok === false) {
        if (this.child) this.terminate(this.child)
      }
    } catch {
      if (this.child) this.terminate(this.child)
    }
  }

  private send(seq: bigint, allowZeroReference: boolean): void {
    const pending = this.pending.get(seq)
    const child = this.child
    if (!pending || pending.sent || !child || !this.ready) return
    const referenceTimeMs = pending.audioTimeMs + this.referenceLeadMs
    // Consuming an older available reference immediately can make the echo lead
    // its render signal. Wait for the bounded lookahead before choosing a frame.
    if (this.referenceLeadMs > 0 && !allowZeroReference &&
        Date.now() < pending.referenceDeadlineMs &&
        (this.remoteFrames.at(-1)?.atMs ?? -Infinity) < referenceTimeMs) return
    const remote = this.takeClosestRemote(referenceTimeMs)
    if (!remote && !allowZeroReference && Date.now() < pending.referenceDeadlineMs) return
    if (remote) this.counts.referenceMatched += 1
    else this.counts.referenceMissing += 1
    pending.sent = true
    clearTimeout(pending.referenceTimer)
    // Startup/reference waiting must not consume the helper's response budget.
    pending.responseTimer = setTimeout(() => this.fallback(seq), this.maxLatencyMs)
    const header = Buffer.alloc(PACKET_HEADER_BYTES)
    INPUT_MAGIC.copy(header, 0)
    header.writeUInt32LE(pending.protocolGeneration, 4)
    header.writeBigUInt64LE(seq, 8)
    try {
      child.stdin.write(Buffer.concat([header, remote ?? Buffer.alloc(AEC_FRAME_BYTES), pending.raw]))
    } catch {
      this.fallback(seq)
    }
  }

  private takeClosestRemote(atMs: number): Buffer | null {
    let closestIndex = -1
    let skew = Number.POSITIVE_INFINITY
    for (let index = 0; index < this.remoteFrames.length; index += 1) {
      const frame = this.remoteFrames[index]
      const nextSkew = Math.abs(frame.atMs - atMs)
      if (nextSkew < skew) {
        closestIndex = index
        skew = nextSkew
      }
    }
    if (closestIndex < 0 || skew > this.maxReferenceSkewMs) {
      this.remoteFrames = this.remoteFrames.filter((frame) => frame.atMs >= atMs - this.maxReferenceSkewMs)
      return null
    }
    const closest = this.remoteFrames[closestIndex]
    // A render stream must not travel backwards after selecting a newer frame.
    this.remoteFrames.splice(0, closestIndex + 1)
    this.remoteFrames = this.remoteFrames.filter((frame) => frame.atMs >= atMs - this.maxReferenceSkewMs)
    return closest.pcm
  }

  private flushWaitingMic(): void {
    for (const [seq, pending] of this.pending) {
      if (pending.sent) continue
      this.send(seq, Date.now() >= pending.referenceDeadlineMs)
    }
  }

  private acceptTiming(lane: 'remote' | 'mic', timing: AudioFrameTiming): boolean {
    if (!Number.isInteger(timing.streamGeneration) || timing.streamGeneration < 1 ||
        !Number.isInteger(timing.sequence) || timing.sequence < 0 ||
        !Number.isFinite(timing.audioTimeMs) || timing.audioTimeMs < 0 ||
        timing.discontinuity !== (timing.sequence === 0)) return false

    const generationKey = lane === 'remote' ? 'remoteStreamGeneration' : 'micStreamGeneration'
    const sequenceKey = lane === 'remote' ? 'remoteSequence' : 'micSequence'
    const currentGeneration = this[generationKey]
    const currentSequence = this[sequenceKey]
    if (currentGeneration === null) {
      // AECを既存captureの途中で有効化した場合、ownerの現在位置を初期anchorとして採る。
      this[generationKey] = timing.streamGeneration
      this[sequenceKey] = timing.sequence
      return true
    }
    if (timing.streamGeneration < currentGeneration) return false
    if (timing.streamGeneration === currentGeneration) {
      if (timing.sequence !== currentSequence + 1 || timing.discontinuity) return false
      this[sequenceKey] = timing.sequence
      return true
    }
    if (!timing.discontinuity || timing.sequence !== 0) return false
    this.resetProtocolTimeline()
    this[generationKey] = timing.streamGeneration
    this[sequenceKey] = timing.sequence
    return true
  }

  private resetProtocolTimeline(): void {
    this.counts.timelineResets += 1
    this.protocolGeneration += 1
    this.remoteFrames = []
    this.fallbackAll()
  }

  private inspectOutput(packet: Buffer, generation: number): void {
    if (!packet.subarray(0, 4).equals(OUTPUT_MAGIC)) {
      this.rejectOutput(generation)
      return
    }
    const packetGeneration = packet.readUInt32LE(4)
    const seq = packet.readBigUInt64LE(8)
    if (generation !== this.generation) {
      this.counts.lateOrInvalid += 1
      return
    }
    const pending = this.pending.get(seq)
    if (!pending) {
      this.rejectOutput(generation)
      return
    }
    if (packetGeneration !== pending.protocolGeneration ||
        pending.protocolGeneration !== this.protocolGeneration) {
      this.rejectOutput(generation)
      return
    }
    clearTimeout(pending.timer)
    clearTimeout(pending.referenceTimer)
    if (pending.responseTimer) clearTimeout(pending.responseTimer)
    this.pending.delete(seq)
    if (pending.rawReturned) {
      this.counts.lateOrInvalid += 1
      return
    }
    const processed = Buffer.from(packet.subarray(PACKET_HEADER_BYTES))
    this.deliver(processed, pending.raw, true)
  }

  private returnRawAtDeadline(seq: bigint): void {
    const pending = this.pending.get(seq)
    if (!pending) return
    if (!pending.sent) {
      this.fallback(seq, false)
      return
    }
    // Meet the capture deadline while retaining the sent request until its own
    // response deadline. A late normal response is reclaimed without redelivery.
    pending.rawReturned = true
    this.deliver(pending.raw, pending.raw, false)
  }

  private fallback(seq: bigint, restartUnresponsiveHelper = true): void {
    const pending = this.pending.get(seq)
    if (!pending) return
    clearTimeout(pending.timer)
    clearTimeout(pending.referenceTimer)
    if (pending.responseTimer) clearTimeout(pending.responseTimer)
    this.pending.delete(seq)
    // Only sent frames can prove an unresponsive helper. Startup has its own deadline.
    if (restartUnresponsiveHelper && pending.sent && this.active && this.child) this.terminate(this.child)
    if (!pending.rawReturned) this.deliver(pending.raw, pending.raw, false)
  }

  private fallbackAll(): void {
    for (const seq of [...this.pending.keys()]) this.fallback(seq, false)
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

  private rejectOutput(generation: number): void {
    this.counts.lateOrInvalid += 1
    const proc = this.child
    if (!proc || generation !== this.generation) return
    // Fence before callbacks: onFrame may synchronously re-enter the producer.
    this.terminate(proc)
    this.fallbackAll()
  }

  private terminate(proc: ChildProcessWithoutNullStreams): void {
    if (this.child === proc) {
      this.ready = false
      this.clearReadyTimer()
    }
    if (this.terminationTimers.has(proc)) return
    const timer = setTimeout(() => proc.kill('SIGKILL'), 100)
    this.terminationTimers.set(proc, timer)
    proc.stdin.end()
    proc.kill('SIGTERM')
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
