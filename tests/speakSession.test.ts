import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { IPC } from '@shared/ipc'
import { config } from '../src/main/config'

type AudioEvent = { kind: 'audio'; pcm: Buffer }

const audioSetupMocks = vi.hoisted(() => ({
  interpreterOn: vi.fn(),
  interpreterOff: vi.fn(),
  isVirtualMicInUse: vi.fn()
}))
const realtimeMocks = vi.hoisted(() => ({
  callbacks: [] as Array<(event: AudioEvent) => void>,
  close: vi.fn()
}))

vi.mock('../src/main/audioSetup', () => audioSetupMocks)
vi.mock('../src/main/pipeline/llm', () => ({
  getLlm: vi.fn().mockResolvedValue({ local: false })
}))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => ({
  chooseSpeakLane: () => 'realtime',
  RealtimeTranslateSession: class {
    constructor(
      _apiKey: string,
      _targetLang: string,
      callbacks: { onEvent: (event: AudioEvent) => void }
    ) {
      realtimeMocks.callbacks.push(callbacks.onEvent)
    }

    sendAudio(): void {}

    close(): void {
      realtimeMocks.close()
    }
  }
}))

import { SpeakController } from '../src/main/speak'

describe('Realtime Speak session isolation (S8-4改2)', () => {
  const originalDrainMaxMs = config.speak.realtime.drainMaxMs

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-key'
    audioSetupMocks.interpreterOn.mockResolvedValue({ ok: true, realMicName: 'Built-in Mic' })
    audioSetupMocks.interpreterOff.mockResolvedValue(undefined)
    audioSetupMocks.isVirtualMicInUse.mockResolvedValue(true)
  })

  afterEach(() => {
    config.speak.realtime.drainMaxMs = originalDrainMaxMs
    delete process.env.OPENAI_API_KEY
    realtimeMocks.callbacks.length = 0
    vi.clearAllMocks()
  })

  it('close後に遅延到着した音声イベントをrendererへ送らない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const store = {
      compressedContext: () => '',
      promptContext: () => '',
      styleExamples: () => [],
      addStylePair: vi.fn()
    } as unknown as ContextStore
    const controller = new SpeakController(
      () => win,
      () => ({ myLang: 'ja', meetingLang: 'en' }),
      store
    )

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(realtimeMocks.callbacks).toHaveLength(1)

    controller.cancel()
    expect(realtimeMocks.close).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })

    realtimeMocks.callbacks[0]({ kind: 'audio', pcm: Buffer.alloc(480) })
    expect(send.mock.calls.some(([channel]) => channel === IPC.M2R.SPEAK_AUDIO_CHUNK)).toBe(false)
  })

  it('S8-5(v2): 音声送出ありならDONE後もspeakingを維持し、再生完了後にidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const store = {
      compressedContext: () => '',
      promptContext: () => '',
      styleExamples: () => [],
      addStylePair: vi.fn()
    } as unknown as ContextStore
    const controller = new SpeakController(
      () => win,
      () => ({ myLang: 'ja', meetingLang: 'en' }),
      store
    )

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    realtimeMocks.callbacks[0]({ kind: 'audio', pcm: Buffer.alloc(480) })

    await (controller as unknown as { finishRealtime(): Promise<void> }).finishRealtime()

    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_CHUNK, expect.any(ArrayBuffer))
    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    expect(controller.phaseNow()).toBe('speaking')
    expect(audioSetupMocks.interpreterOff).not.toHaveBeenCalled()

    controller.onPlaybackDone()
    expect(controller.phaseNow()).toBe('idle')
    expect(audioSetupMocks.interpreterOff).toHaveBeenCalledOnce()
  })

  it('S8-5(v2): rendererへ音声を送っていないセッションはDONE後すぐidleへ戻す', async () => {
    config.speak.realtime.drainMaxMs = 0
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const store = {
      compressedContext: () => '',
      promptContext: () => '',
      styleExamples: () => [],
      addStylePair: vi.fn()
    } as unknown as ContextStore
    const controller = new SpeakController(
      () => win,
      () => ({ myLang: 'ja', meetingLang: 'en' }),
      store
    )

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    await (controller as unknown as { finishRealtime(): Promise<void> }).finishRealtime()

    expect(send).toHaveBeenCalledWith(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    expect(controller.phaseNow()).toBe('idle')
    expect(audioSetupMocks.interpreterOff).toHaveBeenCalledOnce()
  })
})
