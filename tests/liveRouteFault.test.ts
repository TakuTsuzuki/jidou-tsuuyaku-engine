import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))
vi.mock('../src/main/pipeline/simul', () => import('./helpers/simulMock'))

import { resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock } from './helpers/realtimeMock'
import { publishRouteView, resetRouteMock, routeOff } from './helpers/routeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { resetSimulMock, simulSessions } from './helpers/simulMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'

/**
 * AP-114: 同時通訳の成立後に経路が fault になったら、live を ON のまま残さない。
 * 既定入力が実マイクへ戻った状態で「同時通訳中」を表示し続けると、生声が相手へ届いているのに
 * 利用者は AI 訳だけが届いていると思い込む(2026-09-23 OWNER 実地報告)。
 */
describe('AP-114 同時通訳中の経路 fault は live を停止する', () => {
  beforeEach(() => {
    delete process.env.OPENAI_API_KEY
    resetAudioSetupMock()
    resetRouteMock()
    resetLlmMock({ local: true })
    resetRealtimeMock()
    resetSettingsMock()
    resetVoiceAgentMock()
    resetSimulMock()
  })

  afterEach(() => {
    cleanupSpeakControllers()
    vi.clearAllMocks()
  })

  it('Astra V5: external_driftでliveを閉じ、復元前に生声の送達を断定しない', async () => {
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive('simul')
    expect(controller.phaseNow()).toBe('live')

    let restore!: () => void
    routeOff.mockImplementation(() => new Promise<void>(resolve => { restore = resolve }))
    publishRouteView({ kind: 'fault', reason: 'audio_route_external_drift' })

    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    expect(simulSessions[0].closed).toBe(true)
    expect(routeOff).toHaveBeenCalled()
    const messages = onMessage.mock.calls.map(([message]) => String(message))
    expect(messages.some((message) => message.includes('同時通訳を停止'))).toBe(true)
    expect(messages.join(' ')).not.toContain('生声が相手に届いています')
    restore()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
    expect(messages).not.toContain('同時通訳OFF: 生声のみに戻しました')
  })

  it('live でないときの fault は従来どおり通知だけ(開始・停止を起こさない)', async () => {
    const { controller, onMessage } = makeSpeakController()
    publishRouteView({ kind: 'fault', reason: 'audio_route_external_drift' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.phaseNow()).toBe('idle')
    expect(routeOff).not.toHaveBeenCalled()
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('既定入力が他のアプリ'))
  })
})
