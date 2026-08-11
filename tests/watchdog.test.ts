import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/pipeline/stt/localWhisper', () => import('./helpers/localWhisperMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { isVirtualMicInUse, resetAudioSetupMock } from './helpers/audioSetupMock'
import { getLlm, resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetLocalWhisperMock } from './helpers/localWhisperMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import { phaseTimeoutMs } from '../src/main/speak'
import { forceResumeLimitMs, shouldForceResume } from '@shared/micRouting'

describe('S8/R10: Speak phase watchdog', () => {
  it('uses the maximum dwell time for each non-idle phase', () => {
    expect(phaseTimeoutMs('idle')).toBeNull()
    expect(phaseTimeoutMs('live')).toBeNull()
    expect(phaseTimeoutMs('recording')).toBe(120_000)
    expect(phaseTimeoutMs('translating')).toBe(30_000)
    expect(phaseTimeoutMs('speaking')).toBe(30_000)
  })

  it('uses known TTS duration plus five seconds (v2: no cap, long translations play to the end)', () => {
    expect(phaseTimeoutMs('speaking', 8_000)).toBe(13_000)
    expect(phaseTimeoutMs('speaking', 40_000)).toBe(45_000)
  })
})

describe('R10: Listen pause safety', () => {
  it('forces resume once a pause has lasted past the phase limit', () => {
    expect(shouldForceResume(1_000, 30_999)).toBe(false)
    expect(shouldForceResume(1_000, 31_000)).toBe(true)
  })

  it('does not force resume without a pause or when the clock moved backwards', () => {
    expect(shouldForceResume(null, 31_000)).toBe(false)
    expect(shouldForceResume(31_000, 30_000)).toBe(false)
  })

  it('recording中のme取込停止はフェーズウォッチドッグ(120s)より長く待つ', () => {
    // 正当な長時間PTT録音(最大120s)の途中でme書き起こしを再開させない。
    expect(forceResumeLimitMs('recording')).toBeGreaterThan(phaseTimeoutMs('recording')!)
    expect(forceResumeLimitMs('speaking')).toBe(30_000)
    expect(forceResumeLimitMs('translating')).toBe(30_000)
    expect(shouldForceResume(0, 31_000, forceResumeLimitMs('recording'))).toBe(false)
    expect(shouldForceResume(0, forceResumeLimitMs('recording'), forceResumeLimitMs('recording'))).toBe(true)
  })

  it('S17-8: live中のme取込停止は設計上の常態なので強制復帰しない(何時間でも)', () => {
    // v9: live中はme記録=S-Tのtranscript購読、既定入力は仮想マイク(ミックス)。
    // ここで強制復帰するとme-whisperが仮想マイクのAI訳音声を書き起こしログを汚染する
    expect(forceResumeLimitMs('live')).toBe(Number.POSITIVE_INFINITY)
    expect(shouldForceResume(0, 3_600_000, forceResumeLimitMs('live'))).toBe(false)
    expect(shouldForceResume(0, Number.MAX_SAFE_INTEGER, forceResumeLimitMs('live'))).toBe(false)
  })
})

describe('R11-2: Virtual mic route health', () => {
  const warning =
    '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)'

  beforeEach(() => {
    vi.useFakeTimers()
    resetAudioSetupMock()
    isVirtualMicInUse.mockResolvedValue(false)
    resetLlmMock(null)
    resetRealtimeMock()
    resetLocalWhisperMock()
    resetSettingsMock()
    resetVoiceAgentMock()
  })

  afterEach(() => {
    cleanupSpeakControllers()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('warns once 1.5 seconds after interpreter recording starts when the virtual mic is not in use', async () => {
    const { controller, onMessage } = makeSpeakController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('recording')

    await vi.advanceTimersByTimeAsync(1_499)
    expect(onMessage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(isVirtualMicInUse).toHaveBeenCalledTimes(1)
    expect(onMessage).toHaveBeenCalledOnce()
    expect(onMessage).toHaveBeenCalledWith(warning)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(isVirtualMicInUse).toHaveBeenCalledTimes(1)
  })

  it('does not warn when the virtual mic is in use', async () => {
    isVirtualMicInUse.mockResolvedValue(true)
    const { controller, onMessage } = makeSpeakController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(isVirtualMicInUse).toHaveBeenCalledOnce()
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('does nothing after returning to idle before the delayed check', async () => {
    const { controller, onMessage } = makeSpeakController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(0)
    controller.cancel()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(controller.phaseNow()).toBe('idle')
    expect(isVirtualMicInUse).not.toHaveBeenCalled()
    expect(onMessage).not.toHaveBeenCalled()
  })
})

describe('S8-10: Live interpreter recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    process.env.OPENAI_API_KEY = 'test-key'
    resetAudioSetupMock()
    resetLlmMock({ local: false })
    resetRealtimeMock()
    resetLocalWhisperMock()
    resetSettingsMock()
    resetVoiceAgentMock()
  })

  afterEach(() => {
    cleanupSpeakControllers()
    delete process.env.OPENAI_API_KEY
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('keeps live active across 2-second reconnects and returns to idle after three consecutive errors', async () => {
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()

    expect(controller.phaseNow()).toBe('live')
    expect(sessions).toHaveLength(1)
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    expect(controller.rtAudioBytes).toBe(480)

    sessions[0].emit({ kind: 'error', message: 'first' })
    expect(controller.phaseNow()).toBe('live')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sessions).toHaveLength(2)

    sessions[1].emit({ kind: 'error', message: 'second' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sessions).toHaveLength(3)

    sessions[2].emit({ kind: 'error', message: 'third' })
    expect(controller.phaseNow()).toBe('idle')
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('3回連続'))
  })

  it('stops a pending reconnect and drains renderer audio on explicit live stop', async () => {
    const { controller } = makeSpeakController()
    await controller.startLive()
    sessions[0].emit({ kind: 'error', message: 'retry' })

    controller.stopLive()
    await vi.advanceTimersByTimeAsync(2_000)

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions).toHaveLength(1)
  })

  it('resets the consecutive failure count after audio or transcript activity', async () => {
    const { controller } = makeSpeakController()
    await controller.startLive()

    sessions[0].emit({ kind: 'error', message: 'first' })
    await vi.advanceTimersByTimeAsync(2_000)
    sessions[1].emit({ kind: 'audio', pcm: Buffer.alloc(16) })
    sessions[1].emit({ kind: 'error', message: 'second' })
    await vi.advanceTimersByTimeAsync(2_000)
    sessions[2].emit({ kind: 'outputTranscript', delta: 'ok' })
    sessions[2].emit({ kind: 'error', message: 'third' })

    expect(controller.phaseNow()).toBe('live')
  })
})
