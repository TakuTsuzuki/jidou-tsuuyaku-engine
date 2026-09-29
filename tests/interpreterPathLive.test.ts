import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/pipeline/stt/appleSpeech', async (original) => ({
  ...await original<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  AppleSpeechStt: (await import('./helpers/localWhisperMock')).AppleSpeechStt
}))
vi.mock('../experimental/whisper/localWhisper', () => import('./helpers/localWhisperMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { interpreterPathVerdict, isVirtualMicInUse, resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock } from './helpers/realtimeMock'
import { resetLocalWhisperMock } from './helpers/localWhisperMock'
import { routeOff, resetRouteMock } from './helpers/routeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import { config } from '../src/main/config'
import { IPC } from '../src/shared/ipc'
import type { SpeakState } from '../src/shared/types'

/**
 * S6-14(v3)/AP-125: 同時通訳中は、会議アプリが**実際に**どのマイクを読んでいるかを観測し続ける。
 * 2026-09-25 OWNER: 同時通訳 ON で日本語を話すと生声が相手に届き英語が届かない。既定入力の値や
 * 「仮想マイクを誰かが読んでいるか」では、会議アプリが実マイクを読み続ける状態を見分けられなかった。
 */
const RAW = '⚠️ 会議アプリが実マイクを直接読んでいます。生声が相手に届く状態です。会議アプリのマイク設定を「システムと同一(Same as System)」にしてください'
const UNREAD = '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)'

const pathOf = (state: SpeakState) => state.phase === 'live' ? state.path : undefined
const count = (calls: unknown[][], text: string) => calls.filter(([message]) => message === text).length

describe('S6-14(v3) 同時通訳中の実読取デバイス観測', () => {
  const recheckMs = config.speak.routeHealth.liveRecheckMs

  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-key'
    vi.useFakeTimers()
    resetAudioSetupMock()
    resetRouteMock()
    resetLlmMock({ local: false })
    resetRealtimeMock()
    resetLocalWhisperMock()
    resetSettingsMock()
    resetVoiceAgentMock()
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
    cleanupSpeakControllers()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('live 中の再検証は数秒ごと(30 秒では漏れに気づくのが遅すぎる)', () => {
    expect(recheckMs).toBeLessThanOrEqual(3_000)
  })

  it('会議アプリが実マイクを読んでいたら、live を止めずに赤の状態と理由を公開し、通知は1回だけ', async () => {
    interpreterPathVerdict.mockResolvedValue({ state: 'raw_mic', apps: ['Microsoft Teams'] })
    const { controller, onMessage, send } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)

    expect(pathOf(controller.getState())).toEqual({ state: 'raw_mic', apps: ['Microsoft Teams'] })
    expect(count(onMessage.mock.calls, RAW)).toBe(1)
    const published = send.mock.calls.filter(([channel]) => channel === IPC.M2R.SPEAK_STATE).map(([, state]) => state as SpeakState)
    expect(published.some((state) => pathOf(state)?.state === 'raw_mic')).toBe(true)

    await vi.advanceTimersByTimeAsync(recheckMs * 3)
    expect(interpreterPathVerdict).toHaveBeenCalledTimes(4)
    expect(count(onMessage.mock.calls, RAW)).toBe(1)
    // 止めても会議アプリは実マイクを読み続ける。設定が直った瞬間から AI 訳を届けるため live は続ける
    expect(controller.phaseNow()).toBe('live')
    expect(routeOff).not.toHaveBeenCalled()
    // 観測できている間は v2 の判定を使わない
    expect(isVirtualMicInUse).not.toHaveBeenCalled()
  })

  it('N3(監査 2026-09-29): 検証の途中で OFF→ON しても、前の区間の観測(生声の漏れ)を次の区間へ載せない', async () => {
    let resolveFirst!: (view: unknown) => void
    interpreterPathVerdict.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
    interpreterPathVerdict.mockImplementation(() => new Promise(() => undefined))
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)
    expect(interpreterPathVerdict).toHaveBeenCalledTimes(1)

    controller.cancel()
    await vi.advanceTimersByTimeAsync(0)
    await controller.startLive()
    expect(controller.phaseNow()).toBe('live')
    resolveFirst({ state: 'raw_mic', apps: ['Zoom'] })
    await vi.advanceTimersByTimeAsync(0)

    expect(pathOf(controller.getState())).toBeUndefined()
    expect(count(onMessage.mock.calls, RAW)).toBe(0)
  })

  it('設定を直すと ok へ戻り、再び実マイクへ戻されたら新しい事象として再通知する', async () => {
    interpreterPathVerdict.mockResolvedValue({ state: 'raw_mic', apps: ['Zoom'] })
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)
    expect(count(onMessage.mock.calls, RAW)).toBe(1)

    interpreterPathVerdict.mockResolvedValue({ state: 'ok', apps: ['Zoom'] })
    await vi.advanceTimersByTimeAsync(recheckMs)
    expect(pathOf(controller.getState())).toEqual({ state: 'ok', apps: ['Zoom'] })

    interpreterPathVerdict.mockResolvedValue({ state: 'raw_mic', apps: ['Zoom'] })
    await vi.advanceTimersByTimeAsync(recheckMs)
    expect(count(onMessage.mock.calls, RAW)).toBe(2)
  })

  it('漏れから「誰も仮想マイクを読んでいない」へ移ったら、その理由で通知する', async () => {
    interpreterPathVerdict.mockResolvedValue({ state: 'raw_mic', apps: [] })
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)

    interpreterPathVerdict.mockResolvedValue({ state: 'no_reader', apps: [] })
    await vi.advanceTimersByTimeAsync(recheckMs)
    expect(pathOf(controller.getState())).toEqual({ state: 'no_reader', apps: [] })
    expect(count(onMessage.mock.calls, RAW)).toBe(1)
    expect(count(onMessage.mock.calls, UNREAD)).toBe(1)
  })

  it('観測できない環境(旧 helper・macOS 14 未満)では v2 の判定へ落ち、同じ状態を公開する', async () => {
    interpreterPathVerdict.mockResolvedValue(null)
    isVirtualMicInUse.mockResolvedValue(false)
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)

    expect(isVirtualMicInUse).toHaveBeenCalledTimes(1)
    expect(pathOf(controller.getState())).toEqual({ state: 'no_reader', apps: [] })
    expect(count(onMessage.mock.calls, UNREAD)).toBe(1)
  })

  it('live を終えたら状態を消し、観測も止める', async () => {
    interpreterPathVerdict.mockResolvedValue({ state: 'raw_mic', apps: ['Microsoft Teams'] })
    const { controller } = makeSpeakController()
    await controller.startLive()
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)
    expect(pathOf(controller.getState())?.state).toBe('raw_mic')

    controller.cancel()
    await vi.advanceTimersByTimeAsync(recheckMs * 3)
    expect(controller.phaseNow()).toBe('idle')
    expect(interpreterPathVerdict).toHaveBeenCalledTimes(1)

    interpreterPathVerdict.mockResolvedValue({ state: 'ok', apps: [] })
    await controller.startLive()
    expect(pathOf(controller.getState())).toBeUndefined()
  })
})
