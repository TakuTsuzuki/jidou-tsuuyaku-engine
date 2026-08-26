import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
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
  /** 250ms周期の再生位置(入力レートフレーム)・アクティビティ・欠落統計 */
  onPosition?(position: PcmPlayerPosition): void
  /** graceful drain完了(stdin EOF後、リングを再生しきった) */
  onDrained?(info: { playedFrames: number }): void
  onError?(message: string): void
  /** abort()/drained完了以外の終了(クラッシュ・デバイス消滅)。再解決は所有者が行う */
  onExit?(info: { reason: string }): void
}

export class PcmPlayer {
  private readonly helperPath: string
  private readonly opts: PcmPlayerOptions
  private child: ChildProcessWithoutNullStreams | null = null
  private stopping = true
  private ending = false
  private drainedSeen = false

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
    const args = withAudioDeviceUidArgument(
      [
        '--stream',
        deviceName,
        String(this.opts.inputRate),
        String(this.opts.prerollMs ?? SPEAK_REALTIME_PREROLL_MS),
        String(this.opts.rePrerollMs ?? SPEAK_REALTIME_REPREROLL_MS),
        String(this.opts.rebufferAfterMs ?? SPEAK_REBUFFER_AFTER_MS),
        String(this.opts.declickMs ?? SPEAK_DECLICK_RAMP_MS),
        String(this.opts.activityHangoverMs ?? SPEAK_DUCK_HANGOVER_MS)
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
      if (stderrCarry.length > 0) this.inspectStatusLine(stderrCarry)
      stderrCarry = ''
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      this.notifyExit(proc, reason)
    })
  }

  /** PCM16LE monoフレームをヘルパーへ。end()後・停止中はfalse(遅延chunkの破棄) */
  write(frame: ArrayBuffer | Buffer): boolean {
    const child = this.child
    if (!child || this.stopping || this.ending) return false
    child.stdin.write(Buffer.isBuffer(frame) ? frame : Buffer.from(frame))
    return true
  }

  /** graceful drain: stdinを閉じる。ヘルパーは残量を再生しきってdrained報告→終了する */
  end(): void {
    if (!this.child || this.ending) return
    this.ending = true
    this.child.stdin.end()
  }

  /** barge-in即停止(SIGTERM)。onExitは出さない */
  abort(): void {
    this.stopping = true
    const child = this.child
    this.child = null
    if (child) {
      child.stdin.end()
      child.kill('SIGTERM')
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
      if (!('event' in status)) return
      if (status.event === 'position') {
        const p = status as Partial<PcmPlayerPosition>
        this.opts.onPosition?.({
          playedFrames: Number(p.playedFrames ?? 0),
          playing: p.playing === true,
          underruns: Number(p.underruns ?? 0),
          rebuffers: Number(p.rebuffers ?? 0)
        })
        return
      }
      if (status.event === 'drained') {
        this.drainedSeen = true
        const played = 'playedFrames' in status ? Number(status.playedFrames) : 0
        this.opts.onDrained?.({ playedFrames: played })
      }
    } catch {
      this.opts.onError?.(`audio-playの応答が不正です: ${line}`)
    }
  }
}
