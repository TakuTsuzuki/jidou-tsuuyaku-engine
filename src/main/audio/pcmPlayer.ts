import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomBytes, type Hash } from 'node:crypto'
import { join } from 'node:path'
import {
  SPEAK_DECLICK_RAMP_MS,
  SPEAK_DUCK_HANGOVER_MS,
  SPEAK_REALTIME_PREROLL_MS,
  SPEAK_REALTIME_REPREROLL_MS,
  SPEAK_REBUFFER_AFTER_MS
} from '@shared/micRouting'
import {
  withAudioDeviceUidArgument,
  type DeviceUidResolver
} from '@shared/virtualMic'
import { appRoot } from '../paths'
import {
  correlateNinjaMicPayloadV2,
  decodeNinjaMicWriteReceiptV2,
  type NinjaMicPayloadCorrelation,
  type NinjaMicWriteReceiptV2
} from './NinjaMicWriteReceiptV2'
import { AudioRouteCoordinator } from './AudioRouteCoordinator'
import { AudioOutputMixer } from './AudioOutputMixer'
import { NINJAMIC_MAX_DATA_CREDITS_V1, NINJAMIC_MAX_DATA_FRAMES_V1 } from './NinjaMicHelperProtocolV1'

const PROCESS_HELPER_GENERATION = (() => {
  const value = randomBytes(8).readBigUInt64LE()
  return value === 0n ? 1n : value
})()
let nextRouteSequence = 0n
let nextDescriptorSequence = 0n

/**
 * S33-4b: AI音声のネイティブ再生セッション(audio-play --stream)。
 *
 * rendererのAudioWorklet再生(旧audio/speakStream.ts+pcm-stream-player worklet)を
 * 置き換えるプロセス境界。リング/プリロール/アンダーラン/デクリックの再生意味論は
 * ヘルパー(scripts/audio-play.swift)側にあり、このクラスは
 * spawn引数・stdinへのPCM書き込み・stderrイベント(position/drained)の配線だけを持つ。
 *
 * MicFeed(S33-4a)と同じ設計判断(CORE-0b):
 * - **再起動を内蔵しない**: 出力先(仮想マイク)の再解決を伴うため、
 *   所有者(speak/playback.ts)がonExitを受けて行う
 * - stdin EOF=graceful drain(ヘルパーが残量を再生しきってdrained報告→自然終了)、
 *   SIGTERM=abort(barge-in即停止)
 * - CORE-3: 出力デバイスはヘルパーが名前解決した1台のみ。スピーカーへの
 *   フォールバック経路はプロセスに存在しない(AP-05のクラス根絶)
 */

export interface PcmPlayerPosition {
  playedFrames: number
  playing: boolean
  underruns: number
  rebuffers: number
}

export interface PcmPlayerOptions {
  helperPath?: string
  /** stdin PCM16LE monoのサンプルレート(stream=24k、TTS=WAVのレート) */
  inputRate: number
  /** T116: 直前のCoreAudio statusで選択済み具体名をUIDへ厳密解決する。 */
  deviceUidForName?: DeviceUidResolver
  prerollMs?: number
  rePrerollMs?: number
  rebufferAfterMs?: number
  declickMs?: number
  activityHangoverMs?: number
  /** 実helperの起動成功(raw)、または固定descriptorのroute-ready ACK。spawnだけでは通知しない。 */
  onReady?(): void
  /** 250ms周期の再生位置(入力レートフレーム)・アクティビティ・欠落統計 */
  onPosition?(position: PcmPlayerPosition): void
  /** graceful drain完了(stdin EOF後、リングを再生しきった) */
  onDrained?(info: { playedFrames: number; ninjaMicWrite?: NinjaMicPayloadCorrelation }): void
  onError?(message: string): void
  /** abort()/drained完了以外の終了(クラッシュ・デバイス消滅)。再解決は所有者が行う */
  onExit?(info: { reason: string }): void
  /** Node pipe accepted the prior frame and is ready for another bounded admission. */
  onWritable?(): void
  /** Explicit qualification path. Normal playback uses mono PCM; it does not claim an nmwr receipt. */
  fixedDescriptorBridge?: boolean
}

export type PcmWriteAdmission =
  | { kind: 'admitted'; backpressured: boolean }
  | { kind: 'backpressure' }
  | { kind: 'closed' }

export class PcmPlayer {
  private readonly helperPath: string
  private readonly opts: PcmPlayerOptions
  private child: ChildProcessWithoutNullStreams | null = null
  private stopping = true
  private ending = false
  private drainedSeen = false
  private helperGeneration = 0n
  private routeSequence = 0n
  private descriptorSequence = 0n
  private payloadHash: Hash | null = null
  private payloadSha256: string | null = null
  private payloadByteCount = 0n
  private descriptorBegin: {
    ownerClientId: number
    ownerGeneration: number
    ownerProcessId: number
    descriptorStartFrameCursor: bigint
  } | null = null
  private writeReceipt: NinjaMicWriteReceiptV2 | null = null
  private writeReceiptReady: Promise<void> = Promise.resolve()
  private resolveWriteReceipt: (() => void) | null = null
  private writeBlocked = false
  private fixedBridge = false
  private routeTransport: AudioRouteCoordinator | null = null
  private mixer: AudioOutputMixer | null = null
  private mixerReady = false
  private fixedQueue: Buffer[] = []
  private fixedQueueBytes = 0
  private fixedInflight = 0
  private fixedSourceSequence = 1n
  private fixedHasSamples = false
  private fixedEosSent = false
  private fixedSealStarted = false
  private lastPlayedFrames = 0

  constructor(options: PcmPlayerOptions) {
    this.opts = options
    this.helperPath = options.helperPath ?? join(appRoot, 'vendor/bin/audio-play')
  }

  isRunning(): boolean {
    return this.child !== null
  }

  /** 再生開始。動いていれば前のプロセスを畳んでから張り替える */
  start(deviceName: string): void {
    this.abort()
    this.stopping = false
    this.ending = false
    this.drainedSeen = false
    this.helperGeneration = PROCESS_HELPER_GENERATION
    this.routeSequence = ++nextRouteSequence
    this.descriptorSequence = ++nextDescriptorSequence
    this.payloadHash = createHash('sha256')
    this.payloadSha256 = null
    this.payloadByteCount = 0n
    this.descriptorBegin = null
    this.writeReceipt = null
    this.writeReceiptReady = new Promise<void>((resolve) => { this.resolveWriteReceipt = resolve })
    this.writeBlocked = false
    this.fixedBridge = this.opts.fixedDescriptorBridge === true && deviceName.toLowerCase().includes('ninjamic')
    this.routeTransport = null
    this.mixer = null
    this.mixerReady = false
    this.fixedQueue = []
    this.fixedQueueBytes = 0
    this.fixedInflight = 0
    this.fixedSourceSequence = 1n
    this.fixedHasSamples = false
    this.fixedEosSent = false
    this.fixedSealStarted = false
    this.lastPlayedFrames = 0
    const args = withAudioDeviceUidArgument(
      [
        '--stream',
        deviceName,
        String(this.opts.inputRate),
        String(this.opts.prerollMs ?? SPEAK_REALTIME_PREROLL_MS),
        String(this.opts.rePrerollMs ?? SPEAK_REALTIME_REPREROLL_MS),
        String(this.opts.rebufferAfterMs ?? SPEAK_REBUFFER_AFTER_MS),
        String(this.opts.declickMs ?? SPEAK_DECLICK_RAMP_MS),
        String(this.opts.activityHangoverMs ?? SPEAK_DUCK_HANGOVER_MS),
        '--helper-generation',
        this.helperGeneration.toString(),
        '--route-sequence',
        this.routeSequence.toString(),
        '--descriptor-sequence',
        this.descriptorSequence.toString(),
        ...(this.fixedBridge ? ['--descriptor-protocol-v1'] : [])
      ],
      deviceName,
      this.opts.deviceUidForName
    )
    const proc = spawn(
      this.helperPath,
      args,
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    this.child = proc
    // 相手プロセスの先落ち(EPIPE)でmainを道連れにしない
    proc.stdin.on('error', () => {})
    proc.stdin.on('drain', () => {
      if (this.fixedBridge) return
      if (this.child !== proc || this.stopping || this.ending) return
      this.writeBlocked = false
      this.opts.onWritable?.()
    })
    let stderrCarry = ''
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      if (this.child !== proc) return
      stderrCarry += chunk
      const lines = stderrCarry.split('\n')
      stderrCarry = lines.pop() ?? ''
      for (const line of lines) this.inspectStatusLine(line)
    })
    proc.on('error', (error) => this.notifyExit(proc, error.message))
    proc.on('close', (code, signal) => {
      if (this.child !== proc) return
      if (stderrCarry.length > 0) this.inspectStatusLine(stderrCarry)
      stderrCarry = ''
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      this.notifyExit(proc, reason)
    })
    if (this.fixedBridge) {
      try {
        const transport = new AudioRouteCoordinator(proc)
        const mixer = new AudioOutputMixer(transport, this.helperGeneration, this.opts.inputRate)
        this.routeTransport = transport
        this.mixer = mixer
        void mixer.openRoute(this.routeSequence).then(() => {
          if (this.child !== proc || this.stopping) return
          this.mixerReady = true
          this.opts.onReady?.()
          this.pumpFixedBridge()
          this.opts.onWritable?.()
        }).catch((error: unknown) => this.failFixedBridge(error))
      } catch (error) {
        this.failFixedBridge(error)
      }
    }
  }

  /** PCM16LE monoフレームをヘルパーへ。end()後・停止中はfalse(遅延chunkの破棄) */
  write(frame: ArrayBuffer | Buffer): PcmWriteAdmission {
    const child = this.child
    if (!child || this.stopping || this.ending) return { kind: 'closed' }
    if (this.fixedBridge) return this.writeFixedBridge(frame)
    if (this.writeBlocked) return { kind: 'backpressure' }
    const bytes = Buffer.isBuffer(frame) ? frame : Buffer.from(frame)
    this.payloadHash?.update(bytes)
    this.payloadByteCount += BigInt(bytes.byteLength)
    const writable = child.stdin.write(bytes)
    this.writeBlocked = !writable
    return { kind: 'admitted', backpressured: !writable }
  }

  /** graceful drain: stdinを閉じる。ヘルパーは残量を再生しきってdrained報告→終了する */
  end(): void {
    if (!this.child || this.ending) return
    this.ending = true
    this.finishPayloadHash()
    if (this.fixedBridge) {
      this.pumpFixedBridge()
      return
    }
    this.child.stdin.end()
  }

  /** barge-in即停止(SIGTERM)。onExitは出さない */
  abort(): void {
    this.stopping = true
    const child = this.child
    this.child = null
    const transport = this.routeTransport
    this.routeTransport = null
    this.mixer = null
    this.fixedQueue = []
    this.fixedQueueBytes = 0
    if (child) {
      if (transport) transport.fence('player-aborted')
      else {
        child.stdin.end()
        child.kill('SIGTERM')
      }
    }
  }

  private notifyExit(proc: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.stopping || this.child !== proc) return
    this.child = null
    // drained済みの自然終了は正常経路(onDrainedが既に通知済み)
    if (this.drainedSeen) return
    this.opts.onExit?.({ reason })
  }

  private inspectStatusLine(line: string): void {
    if (line.trim().length === 0) return
    try {
      const status: unknown = JSON.parse(line)
      if (typeof status !== 'object' || status === null) return
      if ('ok' in status && status.ok === false) {
        this.opts.onError?.('error' in status ? String(status.error) : 'audio-play failed')
        return
      }
      if (!this.fixedBridge && 'ok' in status && status.ok === true &&
          'inputRate' in status && status.inputRate === this.opts.inputRate) {
        this.opts.onReady?.()
        return
      }
      if (!('event' in status)) return
      if (status.event === 'position') {
        const p = status as Partial<PcmPlayerPosition>
        const playedFrames = Number(p.playedFrames ?? 0)
        this.lastPlayedFrames = playedFrames
        this.opts.onPosition?.({
          playedFrames,
          playing: p.playing === true,
          underruns: Number(p.underruns ?? 0),
          rebuffers: Number(p.rebuffers ?? 0)
        })
        return
      }
      if (status.event === 'descriptor-begin') {
        const raw = status as Record<string, unknown>
        this.descriptorBegin = {
          ownerClientId: Number(raw.ownerClientId),
          ownerGeneration: Number(raw.ownerGeneration),
          ownerProcessId: Number(raw.ownerProcessId),
          descriptorStartFrameCursor: BigInt(String(raw.descriptorStartFrameCursor))
        }
        return
      }
      if (status.event === 'write-receipt-v2' && 'bytesBase64' in status) {
        this.writeReceipt = decodeNinjaMicWriteReceiptV2(Buffer.from(String(status.bytesBase64), 'base64'))
        this.resolveWriteReceipt?.()
        this.resolveWriteReceipt = null
        return
      }
      if (status.event === 'drained') {
        if (this.fixedBridge) return
        this.drainedSeen = true
        const played = 'playedFrames' in status ? Number(status.playedFrames) : 0
        const ninjaMicWrite = this.correlateWriteReceipt()
        this.opts.onDrained?.(ninjaMicWrite ? { playedFrames: played, ninjaMicWrite } : { playedFrames: played })
      }
    } catch {
      this.opts.onError?.(`audio-playの応答が不正です: ${line}`)
    }
  }

  private finishPayloadHash(): void {
    if (this.payloadSha256 !== null || !this.payloadHash) return
    this.payloadSha256 = this.payloadHash.digest('hex')
    this.payloadHash = null
  }

  private correlateWriteReceipt(): NinjaMicPayloadCorrelation | undefined {
    this.finishPayloadHash()
    const begin = this.descriptorBegin
    const receipt = this.writeReceipt
    if (!begin || !receipt || !this.payloadSha256 || this.payloadByteCount <= 0n) return undefined
    return correlateNinjaMicPayloadV2({
      ...begin,
      helperGeneration: this.helperGeneration,
      routeSequence: this.routeSequence,
      descriptorSequence: this.descriptorSequence,
      descriptorEndFrameCursor: receipt.descriptorEndFrameCursor,
      payloadByteCount: this.payloadByteCount,
      payloadSha256: this.payloadSha256
    }, { kind: 'receipt-v2', receipt })
  }

  private writeFixedBridge(frame: ArrayBuffer | Buffer): PcmWriteAdmission {
    const bytes = Buffer.isBuffer(frame) ? Buffer.from(frame) : Buffer.from(frame)
    if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) {
      this.opts.onError?.('PCM16LE payload size is invalid')
      return { kind: 'closed' }
    }
    const maxBytes = this.opts.inputRate * 2 * 30
    if (this.fixedQueueBytes + bytes.byteLength > maxBytes) return { kind: 'backpressure' }
    this.fixedQueue.push(bytes)
    this.fixedQueueBytes += bytes.byteLength
    this.fixedHasSamples = true
    this.pumpFixedBridge()
    return {
      kind: 'admitted',
      backpressured: !this.mixerReady || this.fixedInflight >= NINJAMIC_MAX_DATA_CREDITS_V1
    }
  }

  private pumpFixedBridge(): void {
    const mixer = this.mixer
    if (!mixer || !this.mixerReady || this.stopping || this.fixedSealStarted) return
    while (this.fixedQueue.length > 0 && this.fixedInflight < NINJAMIC_MAX_DATA_CREDITS_V1) {
      const factor = 48_000 / this.opts.inputRate
      if (![1, 2, 3].includes(factor)) return this.failFixedBridge(new Error('unsupported-source-rate'))
      const maxSourceFrames = Math.floor(NINJAMIC_MAX_DATA_FRAMES_V1 / factor)
      const head = this.fixedQueue[0]
      const takeBytes = Math.min(head.byteLength, maxSourceFrames * 2)
      const owned = Buffer.from(head.subarray(0, takeBytes))
      if (takeBytes === head.byteLength) this.fixedQueue.shift()
      else this.fixedQueue[0] = Buffer.from(head.subarray(takeBytes))
      this.fixedQueueBytes -= takeBytes
      const samples = new Float32Array(takeBytes / 2)
      for (let index = 0; index < samples.length; index++) samples[index] = owned.readInt16LE(index * 2) / 32_768
      const sequence = this.fixedSourceSequence++
      this.fixedInflight++
      void mixer.submitSourceChunk(sequence, samples).then((outcome) => {
        if (outcome.kind !== 'sent' || !outcome.routed) throw new Error(
          outcome.kind === 'sent' ? 'fixed-bridge-unproven-route' : `fixed-bridge-${outcome.kind}`
        )
      }).then(() => {
        this.fixedInflight--
        this.opts.onWritable?.()
        this.pumpFixedBridge()
      }).catch((error: unknown) => this.failFixedBridge(error))
    }
    if (!this.ending || this.fixedQueue.length > 0 || this.fixedInflight > 0) return
    if (this.fixedHasSamples && !this.fixedEosSent) {
      this.fixedEosSent = true
      this.fixedInflight++
      const sequence = this.fixedSourceSequence++
      void mixer.finishSource(sequence).then((outcome) => {
        if (outcome.kind !== 'sent' || !outcome.routed) throw new Error(
          outcome.kind === 'sent' ? 'fixed-eos-unproven-route' : `fixed-eos-${outcome.kind}`
        )
      }).then(() => {
        this.fixedInflight--
        this.pumpFixedBridge()
      }).catch((error: unknown) => this.failFixedBridge(error))
      return
    }
    if (!this.fixedHasSamples || this.fixedEosSent) this.sealFixedBridge(mixer)
  }

  private sealFixedBridge(mixer: AudioOutputMixer): void {
    if (this.fixedSealStarted || this.fixedInflight > 0) return
    this.fixedSealStarted = true
    void mixer.sealAndDrain().then((report) => {
      if (report.kind !== 'flushed') throw new Error('fixed-bridge-drain-incomplete')
      const evidence = mixer.payloadEvidence()
      this.payloadByteCount = evidence.payloadByteCount
      this.payloadSha256 = evidence.payloadSha256
      return this.awaitWriteReceipt()
    }).then(() => {
      const ninjaMicWrite = this.correlateWriteReceipt()
      if (!ninjaMicWrite || ninjaMicWrite.kind !== 'payload-committed') {
        throw new Error(`fixed-bridge-nmwr-${ninjaMicWrite?.reason ?? 'missing'}`)
      }
      this.drainedSeen = true
      this.opts.onDrained?.({ playedFrames: this.lastPlayedFrames, ninjaMicWrite })
    }).catch((error: unknown) => this.failFixedBridge(error))
  }

  private async awaitWriteReceipt(): Promise<void> {
    if (this.writeReceipt) return
    let timeout: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        this.writeReceiptReady,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('fixed-bridge-nmwr-timeout')), 5_000)
        })
      ])
    } finally {
      if (timeout !== null) clearTimeout(timeout)
    }
  }

  private failFixedBridge(error: unknown): void {
    if (this.stopping) return
    const message = error instanceof Error ? error.message : 'fixed-bridge-failed'
    this.opts.onError?.(message)
    this.routeTransport?.fence(message)
  }
}
