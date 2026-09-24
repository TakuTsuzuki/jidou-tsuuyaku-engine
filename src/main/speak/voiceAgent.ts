import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { REALTIME_CHUNK_FRAMES, REALTIME_SAMPLE_RATE, rmsInt16 } from '@shared/pcm'
import {
  withAudioDeviceUidArgument,
  type DeviceUidResolver
} from '@shared/virtualMic'
import { appRoot } from '../paths'

/** 480 samples * 2 bytes/sample (24 kHz PCM16 mono, 20 ms). */
export const VOICE_AGENT_FRAME_BYTES = REALTIME_CHUNK_FRAMES * 2

const RESTART_DELAY_MS = 1_000
const MAX_RESTARTS_PER_MINUTE = 6
/** audio-feedは無音時もPCMを出すため、この期間stdout=0はプロセスhangである。 */
export const VOICE_AGENT_OUTPUT_STALL_MS = 10_000

export interface VoiceAgentSession {
  sendAudio24(frame: ArrayBuffer): void
  close(): void
}

export interface VoiceAgentOptions {
  helperPath?: string
  inputGain?: number
  /** Float sample scale (0..1). Zero disables the gate. */
  inputGate?: number
  /** S28-1: liveのApple voice processingは診断用opt-in。初期化失敗はrawへ明示縮退。 */
  voiceProcessing?: boolean
  /** T116: 直前のCoreAudio statusで選択済み具体名をUIDへ厳密解決する。 */
  deviceUidForName?: DeviceUidResolver
  onError?(message: string): void
  /** S-A3: 再起動の予算を使い切り、取り込みを再開できない(終端)。live の所有者が停止へ進める */
  onInputLost?(reason: string): void
  onChunkSent?(): void
  /** S60: input activity only; observer failures must never interrupt PCM delivery. */
  onInputLevel?(rms: number): void
}

/**
 * S17-2: native audio-feed -> Realtime Translation input.
 *
 * audio-feed already performs capture, gain, gate and native-rate -> 24 kHz
 * conversion. This class only restores stdout packet boundaries and forwards
 * each 480-sample packet unchanged.
 */
export class VoiceAgent {
  private readonly helperPath: string
  private readonly inputGain: number
  private readonly inputGate: number
  /** S28-1: 音響AEC(VoiceProcessingIO)。起動2秒以内の異常終了はvpなしへ自動縮退 */
  private voiceProcessing: boolean
  private readonly onError?: (message: string) => void
  private readonly onInputLost?: (reason: string) => void
  private readonly onChunkSent?: () => void
  private readonly onInputLevel?: (rms: number) => void
  private readonly deviceUidForName?: DeviceUidResolver

  private child: ChildProcessWithoutNullStreams | null = null
  private session: VoiceAgentSession | null = null
  private deviceName = ''
  private stopping = true
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private outputStallTimer: ReturnType<typeof setTimeout> | null = null
  private restartCount = 0
  private restartWindowStart = 0

  constructor(options: VoiceAgentOptions = {}) {
    this.helperPath = options.helperPath ?? join(appRoot, 'vendor/bin/audio-feed')
    this.inputGain = options.inputGain ?? 1
    this.inputGate = options.inputGate ?? 0
    this.voiceProcessing = options.voiceProcessing ?? false
    this.deviceUidForName = options.deviceUidForName
    this.onError = options.onError
    this.onInputLost = options.onInputLost
    this.onChunkSent = options.onChunkSent
    this.onInputLevel = options.onInputLevel
  }

  start(deviceName: string, session: VoiceAgentSession): void {
    this.stop()
    this.deviceName = deviceName
    this.session = session
    this.stopping = false
    this.restartCount = 0
    this.restartWindowStart = Date.now()
    this.launch()
  }

  stop(): void {
    if (this.stopping && !this.child && !this.session && !this.restartTimer) return
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    if (this.outputStallTimer) clearTimeout(this.outputStallTimer)
    this.outputStallTimer = null

    const child = this.child
    this.child = null
    if (child) {
      child.stdin.end()
      child.kill('SIGTERM')
    }

    const session = this.session
    this.session = null
    session?.close()
  }

  private launch(): void {
    if (this.stopping || !this.session) return
    const spawnedAt = Date.now()
    const args = withAudioDeviceUidArgument(
      [
        this.deviceName,
        String(this.inputGain),
        String(this.inputGate),
        this.voiceProcessing ? '1' : '0',
        String(REALTIME_SAMPLE_RATE),
        String(REALTIME_CHUNK_FRAMES)
      ],
      this.deviceName,
      this.deviceUidForName
    )
    const proc = spawn(
      this.helperPath,
      args,
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    this.child = proc
    let carry = Buffer.alloc(0)
    let stderrCarry = ''
    let restartScheduled = false

    const armOutputStallWatch = (): void => {
      if (this.outputStallTimer) clearTimeout(this.outputStallTimer)
      this.outputStallTimer = setTimeout(() => {
        this.outputStallTimer = null
        if (this.stopping || this.child !== proc) return
        proc.kill('SIGTERM')
        scheduleRestart(`無出力が${VOICE_AGENT_OUTPUT_STALL_MS}ms継続`)
      }, VOICE_AGENT_OUTPUT_STALL_MS)
    }

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.stopping || this.child !== proc || !this.session) return
      armOutputStallWatch()
      const combined = carry.length === 0 ? chunk : Buffer.concat([carry, chunk])
      const completeBytes = combined.length - (combined.length % VOICE_AGENT_FRAME_BYTES)
      for (let offset = 0; offset < completeBytes; offset += VOICE_AGENT_FRAME_BYTES) {
        const frame = combined.subarray(offset, offset + VOICE_AGENT_FRAME_BYTES)
        const audio = frame.buffer.slice(
          frame.byteOffset,
          frame.byteOffset + frame.byteLength
        ) as ArrayBuffer
        try {
          this.onInputLevel?.(rmsInt16(new Int16Array(audio)))
        } catch {
          // Activity observation is independent of the lossless input path.
        }
        this.session.sendAudio24(audio)
        this.onChunkSent?.()
      }
      carry = Buffer.from(combined.subarray(completeBytes))
    })

    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk: string) => {
      stderrCarry += chunk
      const lines = stderrCarry.split('\n')
      stderrCarry = lines.pop() ?? ''
      for (const line of lines) this.inspectStatusLine(line)
    })

    const scheduleRestart = (reason: string): void => {
      if (restartScheduled || this.stopping || this.child !== proc) return
      restartScheduled = true
      if (this.outputStallTimer) clearTimeout(this.outputStallTimer)
      this.outputStallTimer = null
      this.child = null
      // S28-1: VPIOが環境起因で初期化できない場合(起動直後死)はraw取込へ縮退して継続する
      if (this.voiceProcessing && Date.now() - spawnedAt < 2_000) {
        this.voiceProcessing = false
        this.onError?.(
          '旧VoiceProcessingIOを開始できないためrawマイクで継続します。スピーカー利用時はヘッドセットを使用してください'
        )
      } else {
        this.onError?.(`audio-feedが異常終了しました(${reason})`)
      }

      const now = Date.now()
      if (now - this.restartWindowStart > 60_000) {
        this.restartCount = 0
        this.restartWindowStart = now
      }
      if (this.restartCount >= MAX_RESTARTS_PER_MINUTE) {
        this.onError?.('audio-feedの再起動が1分間に6回を超えたため停止しました')
        this.onInputLost?.('audio-feed-restart-exhausted')
        return
      }
      this.restartCount += 1
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null
        this.launch()
      }, RESTART_DELAY_MS)
    }

    proc.on('error', (error) => {
      scheduleRestart(error.message)
    })
    proc.on('close', (code, signal) => {
      if (stderrCarry.length > 0) this.inspectStatusLine(stderrCarry)
      if (this.stopping || code === 0) return
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      scheduleRestart(reason)
    })
    armOutputStallWatch()
  }

  private inspectStatusLine(line: string): void {
    if (line.trim().length === 0) return
    try {
      const status: unknown = JSON.parse(line)
      if (
        typeof status === 'object' &&
        status !== null &&
        'ok' in status &&
        status.ok === false
      ) {
        const message = 'error' in status ? String(status.error) : 'audio-feed failed'
        this.onError?.(message)
      }
    } catch {
      this.onError?.(`audio-feedの起動応答が不正です: ${line}`)
    }
  }
}
