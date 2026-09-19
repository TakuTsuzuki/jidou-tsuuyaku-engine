import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../src/main/config'
import { splitListenMicFrame } from '../src/main/audio/listenMicSignal'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { resetAudioSetupMock } from './helpers/audioSetupMock'
import { routeOff, resetRouteMock } from './helpers/routeMock'
import { resetLlmMock } from './helpers/llmMock'
import { closeSpy, resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('S8-4改2/S33-4b: Realtime Speak session isolation(ネイティブ再生)', () => {
  const originalDrainMaxMs = config.speak.realtime.drainMaxMs

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetAudioSetupMock()
    resetRouteMock()
    resetLlmMock({ local: false })
    resetRealtimeMock()
    resetSettingsMock()
    resetVoiceAgentMock()
  })

  afterEach(() => {
    cleanupSpeakControllers()
    config.speak.realtime.drainMaxMs = originalDrainMaxMs
    delete process.env.OPENAI_API_KEY
    vi.clearAllMocks()
  })

  it('close後に遅延到着した音声イベントをネイティブ再生へ流さない(barge-in停止)', async () => {
    const { controller, playbackPlayers } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sessions).toHaveLength(1)

    controller.cancel()
    expect(closeSpy).toHaveBeenCalledOnce()

    // barge-in後の遅延音声はネイティブ再生プレイヤーを一切作らない(孤児プレイヤー防止)
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    await flush()
    expect(playbackPlayers).toHaveLength(0)
  })

  it('S64: recording前後は変換を要求せず、開始直後の先頭frameからRealtimeへ全て送る', async () => {
    const { controller } = makeSpeakController({ langs: { myLang: 'zh', meetingLang: 'en' } })
    const unused = {
      get speakInput16(): ArrayBuffer { throw new Error('idle-speak-conversion') },
      get realtimeInput24(): ArrayBuffer { throw new Error('idle-realtime-conversion') }
    }
    controller.pushAudio(unused)
    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))

    for (const sample of [101, 202, 303]) {
      controller.pushAudio(splitListenMicFrame(new Int16Array(2_400).fill(sample).buffer))
    }
    expect(sessions[0].sentAudio)
      .toEqual([101, 202, 303].map((sample) => new Int16Array(1_200).fill(sample).buffer))
    expect(controller.flowCounters()).toMatchObject({ micFramesIn: 3, gateFramesOut: 3 })
    controller.cancel()
    controller.pushAudio(unused)
    expect(sessions[0].sentAudio).toHaveLength(3)
  })

  it('S8-5(v2): 音声送出ありなら排水完了までspeakingを維持し、drained通知でidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const { controller, playbackPlayers } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })

    // 確定タップ(公開API経由。旧テストはprivateのfinishRealtimeを直接呼んでいた)
    controller.onHotkeyTap()
    await vi.waitFor(() => {
      // ネイティブ再生プレイヤーが仮想マイクへ確立され、graceful drain(end)へ入っている
      expect(playbackPlayers).toHaveLength(1)
      expect(playbackPlayers[0].ended).toBe(true)
    })
    expect(playbackPlayers[0].session).toBe('speak-stream')
    expect(playbackPlayers[0].device).toBe('NinjaMic 16ch')
    expect(playbackPlayers[0].written.length).toBeGreaterThan(0)

    expect(controller.phaseNow()).toBe('speaking')
    expect(routeOff).not.toHaveBeenCalled()

    // 排水完了→idle(mainがネイティブ再生のdrainedを直接検知して駆動する=R10)
    playbackPlayers[0].handlers.onDrained({ playedFrames: 480 })
    expect(controller.phaseNow()).toBe('idle')
    // S6-8(v4): 復元はルートマネージャの直列キュー経由(非同期)
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalledOnce())
  })

  it('S8-5(v2): 音声を送っていないセッションは終了後すぐidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const { controller, playbackPlayers } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))

    expect(playbackPlayers).toHaveLength(0)
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalledOnce())
  })

  it('barge-in(speaking中のcancel)はネイティブ再生を即時停止してidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const { controller, playbackPlayers } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))
    expect(controller.phaseNow()).toBe('speaking')

    controller.cancel() // barge-in
    expect(playbackPlayers[0].aborted).toBe(true)
    expect(controller.phaseNow()).toBe('idle')
  })

  it('S19-2: 2秒以内の連続チャンクを1区間へ結合する', async () => {
    const { controller } = makeSpeakController()
    await controller.startLive()
    expect(controller.phaseNow()).toBe('live')

    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(10_000)
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    now.mockReturnValue(11_000)
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    now.mockReturnValue(13_001)
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })

    expect(controller.aiOutIntervals()).toEqual([
      { startMs: 10_000, endMs: 11_000 },
      { startMs: 13_001, endMs: 13_001 }
    ])
    now.mockRestore()
  })
})
