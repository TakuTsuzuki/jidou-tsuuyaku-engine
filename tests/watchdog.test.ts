import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContextStore } from '../src/main/pipeline/context/ContextStore'

const audioSetupMocks = vi.hoisted(() => ({
  interpreterOn: vi.fn(),
  interpreterOff: vi.fn(),
  isVirtualMicInUse: vi.fn()
}))

vi.mock('../src/main/audioSetup', () => audioSetupMocks)
vi.mock('../src/main/pipeline/llm', () => ({ getLlm: vi.fn().mockResolvedValue(null) }))
vi.mock('../src/main/pipeline/stt/localWhisper', () => ({
  LocalWhisperStt: class {
    async start() {
      return { sendAudio: vi.fn(), close: vi.fn().mockResolvedValue(undefined) }
    }
  }
}))

import { phaseTimeoutMs, SpeakController } from '../src/main/speak'
import { shouldForceResume } from '@shared/micRouting'

describe('Speak phase watchdog (R10)', () => {
  it('uses the maximum dwell time for each non-idle phase', () => {
    expect(phaseTimeoutMs('idle')).toBeNull()
    expect(phaseTimeoutMs('recording')).toBe(120_000)
    expect(phaseTimeoutMs('translating')).toBe(30_000)
    expect(phaseTimeoutMs('speaking')).toBe(30_000)
  })

  it('uses known TTS duration plus five seconds, capped at 30 seconds', () => {
    expect(phaseTimeoutMs('speaking', 8_000)).toBe(13_000)
    expect(phaseTimeoutMs('speaking', 40_000)).toBe(30_000)
  })
})

describe('Listen pause safety (R10)', () => {
  it('forces resume once a pause has lasted 30 seconds', () => {
    expect(shouldForceResume(1_000, 30_999)).toBe(false)
    expect(shouldForceResume(1_000, 31_000)).toBe(true)
  })

  it('does not force resume without a pause or when the clock moved backwards', () => {
    expect(shouldForceResume(null, 31_000)).toBe(false)
    expect(shouldForceResume(31_000, 30_000)).toBe(false)
  })
})

describe('Virtual mic route health (R11-2)', () => {
  const warning =
    '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)'
  const controllers: SpeakController[] = []

  const makeController = (onMessage = vi.fn()): [SpeakController, typeof onMessage] => {
    const store = {
      compressedContext: () => '',
      promptContext: () => '',
      styleExamples: () => [],
      addStylePair: vi.fn()
    } as unknown as ContextStore
    const controller = new SpeakController(
      () => null,
      () => ({ myLang: 'ja', meetingLang: 'en' }),
      store,
      undefined,
      undefined,
      onMessage
    )
    controllers.push(controller)
    return [controller, onMessage]
  }

  beforeEach(() => {
    vi.useFakeTimers()
    audioSetupMocks.interpreterOn.mockResolvedValue({ ok: true, realMicName: 'Built-in Mic' })
    audioSetupMocks.interpreterOff.mockResolvedValue(undefined)
    audioSetupMocks.isVirtualMicInUse.mockResolvedValue(false)
  })

  afterEach(() => {
    for (const controller of controllers.splice(0)) controller.cancel()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('warns once 1.5 seconds after interpreter recording starts when BH16 is not in use', async () => {
    const [controller, onMessage] = makeController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('recording')

    await vi.advanceTimersByTimeAsync(1_499)
    expect(onMessage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(audioSetupMocks.isVirtualMicInUse).toHaveBeenCalledTimes(1)
    expect(onMessage).toHaveBeenCalledOnce()
    expect(onMessage).toHaveBeenCalledWith(warning)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(audioSetupMocks.isVirtualMicInUse).toHaveBeenCalledTimes(1)
  })

  it('does not warn when BH16 is in use', async () => {
    audioSetupMocks.isVirtualMicInUse.mockResolvedValue(true)
    const [controller, onMessage] = makeController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(audioSetupMocks.isVirtualMicInUse).toHaveBeenCalledOnce()
    expect(onMessage).not.toHaveBeenCalled()
  })

  it('does nothing after returning to idle before the delayed check', async () => {
    const [controller, onMessage] = makeController()

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(0)
    controller.cancel()
    await vi.advanceTimersByTimeAsync(1_500)

    expect(controller.phaseNow()).toBe('idle')
    expect(audioSetupMocks.isVirtualMicInUse).not.toHaveBeenCalled()
    expect(onMessage).not.toHaveBeenCalled()
  })
})
