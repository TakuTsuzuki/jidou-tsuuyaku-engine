import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { config } from '../src/main/config'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { interpreterOff, resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { closeSpy, resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'

describe('S8-4改2: Realtime Speak session isolation', () => {
  const originalDrainMaxMs = config.speak.realtime.drainMaxMs

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetAudioSetupMock()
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

  it('close後に遅延到着した音声イベントをrendererへ送らない', async () => {
    const { controller, send } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sessions).toHaveLength(1)

    controller.cancel()
    expect(closeSpy).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })

    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    expect(send.mock.calls.some(([channel]) => channel === IPC.M2R.SPEAK_AUDIO_CHUNK)).toBe(false)
  })

  it('S8-5(v2): 音声送出ありならDONE後もspeakingを維持し、再生完了後にidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const { controller, send } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })

    // 確定タップ(公開API経由。旧テストはprivateのfinishRealtimeを直接呼んでいた)
    controller.onHotkeyTap()
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    )

    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_CHUNK, expect.any(ArrayBuffer))
    expect(controller.phaseNow()).toBe('speaking')
    expect(interpreterOff).not.toHaveBeenCalled()

    controller.onPlaybackDone()
    expect(controller.phaseNow()).toBe('idle')
    // S6-8(v4): 復元はルートマネージャの直列キュー経由(非同期)
    await vi.waitFor(() => expect(interpreterOff).toHaveBeenCalledOnce())
  })

  it('S8-5(v2): rendererへ音声を送っていないセッションはDONE後すぐidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const { controller, send } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    controller.onHotkeyTap()
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    )

    expect(controller.phaseNow()).toBe('idle')
    await vi.waitFor(() => expect(interpreterOff).toHaveBeenCalledOnce())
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
