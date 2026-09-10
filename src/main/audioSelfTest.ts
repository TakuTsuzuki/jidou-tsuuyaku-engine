import { resolveVirtualMicName } from '@shared/virtualMic'
import type { LoopbackResult } from '@shared/types'
import type { PcmWriteAdmission } from './audio/pcmPlayer'

/**
 * S6-7(S33-4b): AI音声経路の自己診断(mainプロセス所有)。
 *
 * テストトーンを候補順で解決した仮想マイクの**出力**へネイティブ再生(audio-play)し、
 * 同じ仮想マイクの**入力**をネイティブ取込(audio-feed)で受信検証する。
 * OKなのに相手へ届かない場合は会議アプリのマイク固定が原因(「システムと同一」を案内)。
 *
 * 旧rendererのaudio/diagnostics.ts(AudioContext+getUserMediaループバック)の置き換え:
 * 再生とsink解決がmainへ移った(S33-4b)ため、rendererに診断だけを残す理由が消えた。
 * 検証の意味論(送信=トーン再生 / 受信=同一デバイス入力のピーク測定)は同じ。
 */

export interface SelfTestDeviceSnapshot {
  devices: readonly { name: string; inputs: number; outputs: number }[]
  defaultInput: string
}

export interface SelfTestPlayerLike {
  start(deviceName: string): void
  write(frame: ArrayBuffer | Buffer): PcmWriteAdmission
  end(): void
  abort(): void
  isRunning(): boolean
}

export interface SelfTestFeedLike {
  start(deviceName: string, voiceProcessing?: boolean): void
  stop(): void
}

export interface AudioSelfTestDeps {
  deviceStatus(): Promise<SelfTestDeviceSnapshot>
  virtualMicCandidates: readonly string[]
  /** helperProcesses.createPcmPlayer('self-test', …)を注入する */
  createPlayer(handlers: {
    onReady(): void
    onError(message: string): void
    onExit(info: { reason: string }): void
  }): SelfTestPlayerLike
  /** helperProcesses.createMicFeed('self-test', …)を注入する */
  createFeed(handlers: {
    onFrame(frame: ArrayBuffer): void
    onReady(): void
    onError(message: string): void
    onExit(info: { reason: string; uptimeMs: number }): void
  }): SelfTestFeedLike
  /** テストトーン長(既定400ms=旧rendererと同じ) */
  toneMs?: number
  /** 受信観測窓(既定700ms=旧rendererと同じ) */
  listenMs?: number
  /** 各送受信helperの起動待ち上限。未準備のままトーンを捨てない。 */
  readyTimeoutMs?: number
  /** 受信ピーク(int16絶対値)の合格閾値。既定655≒フルスケール2%(旧0.02と同値) */
  peakThreshold?: number
}

const TONE_HZ = 440
const TONE_RATE = 24_000

/** 440Hzのテストトーン(PCM16 mono、振幅0.3)。 */
export function selfTestTonePcm(sampleRate: number, durationMs: number): ArrayBuffer {
  const frames = Math.round((sampleRate * durationMs) / 1000)
  const pcm = new Int16Array(frames)
  for (let i = 0; i < frames; i++) {
    pcm[i] = Math.round(0.3 * 32_767 * Math.sin((2 * Math.PI * TONE_HZ * i) / sampleRate))
  }
  return pcm.buffer as ArrayBuffer
}

export async function runVirtualMicSelfTest(deps: AudioSelfTestDeps): Promise<LoopbackResult> {
  let snapshot: SelfTestDeviceSnapshot
  try {
    snapshot = await deps.deviceStatus()
  } catch {
    return 'no-device'
  }
  // ループバック検証は同一仮想マイクの出力(再生)と入力(受信)の両面が要る
  const name = resolveVirtualMicName(
    snapshot.devices
      .filter((device) => device.inputs > 0 && device.outputs > 0)
      .map((device) => device.name),
    deps.virtualMicCandidates
  )
  if (!name) return 'no-device'

  let peak = 0
  let observingTone = false
  let failed = false
  let resolveFeedReady!: (ready: boolean) => void
  let resolvePlayerReady!: (ready: boolean) => void
  const feedReady = new Promise<boolean>((resolve) => { resolveFeedReady = resolve })
  const playerReady = new Promise<boolean>((resolve) => { resolvePlayerReady = resolve })
  const fail = () => {
    failed = true
    resolveFeedReady(false)
    resolvePlayerReady(false)
  }
  const waitForReady = async (ready: Promise<boolean>): Promise<boolean> => {
    const timeout = setTimeout(fail, deps.readyTimeoutMs ?? 2_000)
    try {
      return await ready && !failed
    } finally {
      clearTimeout(timeout)
    }
  }
  const feed = deps.createFeed({
    onFrame: (frame) => {
      if (!observingTone) return
      const pcm = new Int16Array(frame)
      for (let i = 0; i < pcm.length; i++) {
        const a = Math.abs(pcm[i])
        if (a > peak) peak = a
      }
    },
    onReady: () => resolveFeedReady(true),
    onError: fail,
    onExit: fail
  })
  const player = deps.createPlayer({ onReady: () => resolvePlayerReady(true), onError: fail, onExit: fail })
  try {
    feed.start(name)
    if (!await waitForReady(feedReady)) return 'unavailable'
    player.start(name)
    if (!await waitForReady(playerReady)) return 'unavailable'
    observingTone = true
    if (player.write(selfTestTonePcm(TONE_RATE, deps.toneMs ?? 400)).kind !== 'admitted') {
      return 'unavailable'
    }
    player.end()
    await new Promise((resolve) => setTimeout(resolve, deps.listenMs ?? 700))
  } finally {
    player.abort()
    feed.stop()
  }
  return failed ? 'unavailable' : peak > (deps.peakThreshold ?? 655) ? 'ok' : 'no-signal'
}
