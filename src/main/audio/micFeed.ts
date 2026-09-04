import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import {
  withAudioDeviceUidArgument,
  type DeviceUidResolver
} from '@shared/virtualMic'
import { appRoot } from '../paths'
import { AudioFrameTimeline, type AudioFrameTiming } from './frameTimeline'

/**
 * S33-4a: 自分マイクのネイティブ取込(audio-feedの取込枝)。
 *
 * rendererのgetUserMedia+AudioWorklet取込(旧audio/capture.ts)を置き換える。
 * 出力はrenderer時代と同じ48kHz PCM16 mono/50msフレームで、16k/24kへの分配は
 * 従来どおりmain入口(downsample48to16/downsample48to24)が行う=CORE-2のロスレス
 * 経路(ChannelIngest/AudioJournal)は源が変わるだけで無改変。
 *
 * VoiceAgent(S17-2 live用)との差分と、クラスを分けた理由(CORE-0):
 * - フレーム尺(50ms/48k vs 20ms/24k)と送り先(コールバック vs RealtimeSession)
 * - **再起動を内蔵しない**: マイクセッションの再起動はデバイス再解決
 *   (S7-7既定入力追従・S7-18死亡除外)を伴うため、所有者=MicSessionControllerが行う。
 *   VoiceAgentは同一デバイスへの単純再起動で足りる(liveは区間ごとに解決し直す)
 */

/** 48kHz取込(rendererの旧AudioContext 48kHzと同形式。S7-19) */
export const MIC_FEED_OUTPUT_RATE = 48_000
/** 50msフレーム(S1-12ジャーナルのframeMs=50と一致させ、リング容量の意味を保つ) */
export const MIC_FEED_CHUNK_FRAMES = 2_400

export interface MicFeedOptions {
  helperPath?: string
  inputGain?: number
  /** audio-feed内ゲート(S8-16と同じ意味論)。マイクセッションは0=無効で使う */
  inputGate?: number
  outputRate?: number
  chunkFrames?: number
  /** T116: 直前のCoreAudio statusで選択済み具体名をUIDへ厳密解決する。 */
  deviceUidForName?: DeviceUidResolver
  onFrame(frame: ArrayBuffer, timing: AudioFrameTiming): void
  /** audio-feedが最初の完全PCM frameを返した時点。statusだけのfalse-readyを許さない。 */
  onReady?(): void
  /** S64: status後にPCMが来ないcaptureを異常終了へ合流させる期限。 */
  firstFrameTimeoutMs?: number
  onError?(message: string): void
  /** stop()以外の終了通知。再起動判断(再解決・回数上限)は所有者が行う */
  onExit?(info: { reason: string; uptimeMs: number }): void
}

export class MicFeed {
  private readonly helperPath: string
  private readonly inputGain: number
  private readonly inputGate: number
  private readonly outputRate: number
  private readonly chunkFrames: number
  private readonly frameBytes: number
  private readonly deviceUidForName?: DeviceUidResolver
  private readonly onFrame: (frame: ArrayBuffer, timing: AudioFrameTiming) => void
  private readonly onReady?: () => void
  private readonly firstFrameTimeoutMs: number
  private readonly onError?: (message: string) => void
  private readonly onExit?: (info: { reason: string; uptimeMs: number }) => void
  private streamGeneration = 0

  private child: ChildProcessWithoutNullStreams | null = null
  private stopping = true

  constructor(options: MicFeedOptions) {
    this.helperPath = options.helperPath ?? join(appRoot, 'vendor/bin/audio-feed')
    this.inputGain = options.inputGain ?? 1
    this.inputGate = options.inputGate ?? 0
    this.outputRate = options.outputRate ?? MIC_FEED_OUTPUT_RATE
    this.chunkFrames = options.chunkFrames ?? MIC_FEED_CHUNK_FRAMES
    this.frameBytes = this.chunkFrames * 2
    this.deviceUidForName = options.deviceUidForName
    this.onFrame = options.onFrame
    this.onReady = options.onReady
    this.firstFrameTimeoutMs = options.firstFrameTimeoutMs ?? 1_500
    this.onError = options.onError
    this.onExit = options.onExit
  }

  isRunning(): boolean {
    return this.child !== null
  }

  /** 取込開始。既に動いていれば前のプロセスを畳んでから張り替える(デバイス変更) */
  start(deviceName: string, voiceProcessing = false): void {
    this.stop()
    this.stopping = false
    const spawnedAt = Date.now()
    const args = withAudioDeviceUidArgument(
      [
        deviceName,
        String(this.inputGain),
        String(this.inputGate),
        voiceProcessing ? '1' : '0',
        String(this.outputRate),
        String(this.chunkFrames)
      ],
      deviceName,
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
    let exited = false
    let ready = false
    let forcedExitReason: string | null = null
    let firstFrameTimer: ReturnType<typeof setTimeout> | null = null
    const timeline = new AudioFrameTimeline(() => ++this.streamGeneration)

    const clearFirstFrameTimer = (): void => {
      if (firstFrameTimer) clearTimeout(firstFrameTimer)
      firstFrameTimer = null
    }

    const notifyReady = (): void => {
      if (ready) return
      ready = true
      clearFirstFrameTimer()
      this.onReady?.()
    }

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.stopping || this.child !== proc) return
      const combined = carry.length === 0 ? chunk : Buffer.concat([carry, chunk])
      const completeBytes = combined.length - (combined.length % this.frameBytes)
      if (completeBytes > 0) notifyReady()
      const timings = timeline.stampBurst(completeBytes / this.frameBytes)
      for (let offset = 0, index = 0; offset < completeBytes; offset += this.frameBytes, index += 1) {
        const frame = combined.subarray(offset, offset + this.frameBytes)
        this.onFrame(
          frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer,
          timings[index]
        )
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

    const notifyExit = (reason: string): void => {
      if (exited || this.stopping || this.child !== proc) return
      exited = true
      clearFirstFrameTimer()
      this.child = null
      this.onExit?.({ reason: forcedExitReason ?? reason, uptimeMs: Date.now() - spawnedAt })
    }
    proc.on('error', (error) => notifyExit(error.message))
    proc.on('close', (code, signal) => {
      if (stderrCarry.length > 0) this.inspectStatusLine(stderrCarry)
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      notifyExit(reason)
    })

    firstFrameTimer = setTimeout(() => {
      if (ready || this.stopping || this.child !== proc) return
      forcedExitReason = 'first PCM frame timeout'
      this.onError?.('audio-feedは起動しましたが音声フレームを返しませんでした')
      proc.stdin.end()
      proc.kill('SIGTERM')
    }, this.firstFrameTimeoutMs)
  }

  stop(): void {
    this.stopping = true
    const child = this.child
    this.child = null
    if (child) {
      child.stdin.end()
      child.kill('SIGTERM')
    }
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
