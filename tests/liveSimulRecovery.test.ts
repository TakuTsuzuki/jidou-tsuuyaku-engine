import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))
vi.mock('../src/main/pipeline/simul', () => import('./helpers/simulMock'))

import { resetAudioSetupMock } from './helpers/audioSetupMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions as realtimeSessions } from './helpers/realtimeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { resetSimulMock, simulSessions } from './helpers/simulMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import {
  createTranscriptState,
  flushTranscriptState,
  pushTranscriptDelta
} from '../src/main/speak/transcriptAgent'

/**
 * S16-7: simulレーンの単発(非fatal)エラーでliveセッションを破棄しない。
 *
 * 実地2026-08-11: LLM/TTS/STTの単発失敗(例: guardAppendのabort)がerrorイベントとして
 * 上がるたびに、live.tsがセッション+VoiceAgent(=マイク供給)を丸ごと破棄→2秒reconnect
 * していた。この間の発話が全損し、S-Tのsourceコミットが数秒分まるごと欠落した
 * (再現: scripts/simul-replay.ts --teardown-at)。SimulSession配下は自己回復する設計
 * (IncrementalTranslatorのdirty追走・InferenceSchedulerの継続)のため、破棄はfatal
 * (連続3失敗)に限る。
 */
describe('S16-7: simul単発エラーの回復', () => {
  beforeEach(() => {
    delete process.env.OPENAI_API_KEY
    resetAudioSetupMock()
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

  it('非fatalエラーではセッションを破棄せず、S-T配信が同一セグメントで継続する', async () => {
    const { controller, onTranscript } = makeSpeakController()
    await controller.startLive('simul')
    expect(simulSessions).toHaveLength(1)
    const session = simulSessions[0]

    session.emit({ kind: 'inputTranscript', delta: '会議は' })
    session.emit({ kind: 'error', message: 'simul translate: abort(単発)', fatal: false })

    expect(session.closed).toBe(false)
    expect(controller.phaseNow()).toBe('live')

    session.emit({ kind: 'inputTranscript', delta: 'マイクテストで' })
    expect(onTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ source: '会議はマイクテストで', isFinal: false })
    )
    // 再作成もしない(2秒reconnectの隙間で音声が失われない)
    await new Promise((r) => setTimeout(r, 30))
    expect(simulSessions).toHaveLength(1)
  })

  it('fatalは従来どおり破棄し、書きかけセグメントをflushで確定する', async () => {
    const { controller, onTranscript } = makeSpeakController()
    await controller.startLive('simul')
    const session = simulSessions[0]

    session.emit({ kind: 'inputTranscript', delta: '英語の' })
    session.emit({ kind: 'error', message: '翻訳失敗: 連続3回', fatal: true })

    expect(session.closed).toBe(true)
    expect(onTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ source: '英語の', isFinal: true })
    )
  })

  it('fatal再接続後のspokenは旧セグメントへ投機ペアリングしない(訳ずれ防止)', async () => {
    const { controller, onTranscript } = makeSpeakController()
    await controller.startLive('simul')
    const first = simulSessions[0]

    first.emit({ kind: 'inputTranscript', delta: '英語の' })
    first.emit({ kind: 'error', message: '翻訳失敗: 連続3回', fatal: true })
    const flushed = onTranscript.mock.calls.map(([d]) => d).find((d) => d.isFinal)
    expect(flushed).toBeDefined()

    // recordFailure→2秒でsimulを再作成する(OPENAI_API_KEYなし=realtime縮退不可)
    await vi.waitFor(() => expect(simulSessions).toHaveLength(2), { timeout: 4_000 })
    const second = simulSessions[1]

    second.emit({ kind: 'inputTranscript', delta: '再生経路が' })
    second.emit({ kind: 'outputTranscript', delta: 'the playback path' })
    const spokenDraft = onTranscript.mock.calls
      .map(([d]) => d)
      .find((d) => d.spoken.includes('the playback path'))
    expect(spokenDraft).toBeDefined()
    // 旧セッションの確定セグメント(英語の)へ追記されない
    expect(spokenDraft?.id).not.toBe(flushed?.id)
    expect(spokenDraft?.source).toBe('再生経路が')
  }, 10_000)

  it('fatal+OpenAIキーありはrealtimeへ片道縮退する(既存仕様の回帰確認)', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    const { controller } = makeSpeakController()
    await controller.startLive('simul')
    const session = simulSessions[0]

    session.emit({ kind: 'error', message: 'TTS失敗: 連続3回', fatal: true })

    expect(session.closed).toBe(true)
    expect(realtimeSessions).toHaveLength(1)
    expect(controller.phaseNow()).toBe('live')
  })
})

describe('S16-7: flushTranscriptState(force)はペアリング状態も畳む', () => {
  it('force後のspokenは直前finalへ追記されず新セグメントになる', () => {
    let state = createTranscriptState('st')
    state = pushTranscriptDelta(state, 'source', '英語の', 1_000).state

    const flushed = flushTranscriptState(state, 1_100, true)
    expect(flushed.emissions).toEqual([
      expect.objectContaining({ source: '英語の', isFinal: true })
    ])
    expect(flushed.state.recentFinal).toBeNull()
    expect(flushed.state.lastFinal).toBeNull()

    // 3秒窓内のspokenでも旧finalへは投機ペアリングしない
    const next = pushTranscriptDelta(flushed.state, 'spoken', 'the playback path', 1_200)
    expect(next.emissions).toEqual([
      expect.objectContaining({ source: '', spoken: 'the playback path', isFinal: false })
    ])
  })

  it('通常flush(途絶)は従来どおり投機ペアリングを維持する(S17-9回帰確認)', () => {
    let state = createTranscriptState('st')
    state = pushTranscriptDelta(state, 'source', '予算を確認します。', 1_000).state
    // 文末記号で即final→recentFinalが残る
    const spoken = pushTranscriptDelta(state, 'spoken', 'I will check the budget', 1_500)
    expect(spoken.emissions).toEqual([
      expect.objectContaining({ source: '予算を確認します。', spoken: 'I will check the budget' })
    ])
  })
})
