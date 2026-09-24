import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))
vi.mock('../src/main/pipeline/simul', () => import('./helpers/simulMock'))

import type { Mock } from 'vitest'
import { resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions as realtimeSessions } from './helpers/realtimeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { resetSimulMock } from './helpers/simulMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'

const NOTICE = '同時通訳の接続が切れました。再接続しています(この間の発話は通訳されません)'
const noticeCount = (onMessage: Mock): number =>
  onMessage.mock.calls.filter(([message]) => message === NOTICE).length

/**
 * S52-3: サイレント再接続の可視化。
 *
 * 監査所見: recordFailureはfailures<3のとき無通知で2秒後に再接続し、再接続窓
 * (audio-feed再spawn+WS確立で2.5秒以上)の発話が無通知で全損していた。本人も相手も
 * 欠落を検知できない(live.ts S16-7のコメント自身が同型事故を記録)。
 * 再接続エピソードの初回失敗で1回だけ通知し、正常イベントでエピソードを畳む。
 */
describe('S52-3: live再接続エピソードの可視化', () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetAudioSetupMock()
    resetLlmMock({ local: false })
    resetRealtimeMock()
    resetSettingsMock()
    resetVoiceAgentMock()
    resetSimulMock()
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
    cleanupSpeakControllers()
    vi.clearAllMocks()
  })

  it('初回失敗で1回だけ通知し、連続失敗で連打しない。3回目は既存の停止メッセージのまま', async () => {
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive('realtime')
    expect(realtimeSessions).toHaveLength(1)

    realtimeSessions[0].emit({ kind: 'error', message: 'boom-1' })
    expect(noticeCount(onMessage)).toBe(1)
    expect(controller.phaseNow()).toBe('live')

    // 2秒reconnectで2本目が生える。2連続目の失敗では通知しない
    await vi.waitFor(() => expect(realtimeSessions).toHaveLength(2), { timeout: 4_000 })
    realtimeSessions[1].emit({ kind: 'error', message: 'boom-2' })
    expect(noticeCount(onMessage)).toBe(1)

    // 3連続失敗は既存の停止メッセージ+idle(変更しない)
    await vi.waitFor(() => expect(realtimeSessions).toHaveLength(3), { timeout: 4_000 })
    realtimeSessions[2].emit({ kind: 'error', message: 'boom-3' })
    expect(noticeCount(onMessage)).toBe(1)
    expect(onMessage).toHaveBeenCalledWith('同時通訳の再接続に3回連続で失敗しました: boom-3')
    // S-A3: 枯渇は同時通訳 OFF と同じ停止経路(既定入力の復元を待ってから idle)を通る
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
  }, 15_000)

  it('正常イベントでエピソードが畳まれ、次の切断でまた1回通知する', async () => {
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive('realtime')

    realtimeSessions[0].emit({ kind: 'error', message: 'boom-1' })
    expect(noticeCount(onMessage)).toBe(1)

    await vi.waitFor(() => expect(realtimeSessions).toHaveLength(2), { timeout: 4_000 })
    // 正常イベント(ready復帰)=エピソード終了。次の切断は新エピソードとして通知
    realtimeSessions[1].emit({ kind: 'outputTranscript', delta: 'hello' })
    realtimeSessions[1].emit({ kind: 'error', message: 'boom-2' })
    expect(noticeCount(onMessage)).toBe(2)
    expect(controller.phaseNow()).toBe('live')
  }, 10_000)
})
