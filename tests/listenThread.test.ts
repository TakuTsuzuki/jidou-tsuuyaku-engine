import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment } from '@shared/types'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/inkdown', () => ({
  inkdownStatus: () => ({ available: false, vaultPath: null }),
  saveMinutesToFolder: vi.fn(),
  saveMinutesToInkdown: vi.fn()
}))
vi.mock('../src/main/pipeline/copilot/Suggester', () => ({
  Suggester: class {
    async suggest(): Promise<null> {
      return null
    }
  }
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import { listenSessions, resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock, translateCalls } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

function sentSegments(send: ReturnType<typeof vi.fn>): TranscriptSegment[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.TRANSCRIPT)
    .map(([, seg]) => seg as TranscriptSegment)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('S11-2: 言語ライブ切替時の訳バックフィル', () => {
  it('不足言語の訳だけを追加生成し、既存訳を破壊しない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush() // refreshProviders完了待ち
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    // 相手(en)の確定 → ja訳が生成される
    listenSessions[0].emit({ utteranceId: 'u1', text: 'hello', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    await flush()
    expect(translateCalls).toEqual([{ text: 'hello', targetLang: 'ja' }])

    // 自分の言語をzhへ切替 → zh訳だけが追加生成される(jaは再生成しない)
    resetTranslatorMock()
    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    expect(translateCalls).toEqual([{ text: 'hello', targetLang: 'zh' }])

    // ContextStoreの最終形は ja/zh 両方の訳を保持している(非破壊マージ)
    const finals = pipeline.getStore().finalSegments()
    expect(finals).toHaveLength(1)
    expect(finals[0].translations).toEqual({ ja: 'ja訳:hello', zh: 'zh訳:hello' })
  })
})

describe('S13-1/R20: スレッド初期化', () => {
  it('セグメント・文脈を破棄し、会議ブリーフ(S2-10)は保持する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.setBrief({
      agenda: '価格戦略',
      participants: '山田',
      myRole: '',
      glossary: [{ term: 'PMF', translation: 'プロダクトマーケットフィット' }]
    })

    listenSessions[0].emit({ utteranceId: 'u1', text: 'hello', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    await flush()
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)

    pipeline.resetThread('meeting-test-2')

    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    expect(pipeline.getStore().brief.agenda).toBe('価格戦略')
    expect(pipeline.getStore().brief.glossary).toHaveLength(1)
    // rendererへ空のLiveMinutesを通知して表示を初期化する
    expect(send).toHaveBeenCalledWith(
      IPC.M2R.LIVE_MINUTES,
      expect.objectContaining({ currentIssue: '', points: [] })
    )
  })

  it('初期化前に走っていた翻訳結果を新スレッドへ混入させない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({ utteranceId: 'u1', text: 'old thread', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    pipeline.resetThread('meeting-test-2') // 翻訳ジョブ完了前に初期化
    await flush()

    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    // 旧スレッドのセグメントはUIへ流れていても、初期化後のstoreへは入らない
    expect(sentSegments(send).every((seg) => seg.text === 'old thread')).toBe(true)
  })
})

describe('S17-5: S-T segmentのListen/ContextStore合流', () => {
  it('同一IDのpartialを即時IPC配信し、finalだけを議事録文脈に記録する', () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)

    pipeline.addSpeakTranscript({
      id: 'st-me-test-0',
      source: '予算を確認',
      spoken: 'Review the budget',
      isFinal: false
    })
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)

    pipeline.addSpeakTranscript({
      id: 'st-me-test-0',
      source: '予算を確認します。',
      spoken: 'I will review the budget.',
      isFinal: true
    })

    const emitted = sentSegments(send).filter((segment) => segment.id === 'st-me-test-0')
    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toMatchObject({ isFinal: false, text: '予算を確認' })
    expect(emitted[1]).toMatchObject({
      isFinal: true,
      text: '予算を確認します。',
      translations: { en: 'I will review the budget.' }
    })
    expect(pipeline.getStore().finalSegments()).toEqual([emitted[1]])
  })
})

describe('S19-3/S19-4: LogArbiter書き込み一元化と壁時計変換', () => {
  it('AI送出区間内の送出訳エコーをremote finalから除外する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win, () => [{ startMs: 99_000, endMs: 99_500 }])
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    pipeline.addSpeakTranscript({
      id: 'st-me-echo-source',
      source: '私は鈴木拓です',
      spoken:
        "Um, my name is Taku Tsudzuki, and I have a lovely little daughter and a lovely little wife, and I'm a thirty-three-year-old man living the best days of my life.",
      isFinal: true
    })
    listenSessions[0].emit({
      utteranceId: 'remote-echo',
      text: 'My name is Taku Suzuki.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'remote-echo' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'remote-echo')).toBe(false)
  })

  it('採択済みremote原文と一致するS-T final(マイク混入)を除外しpartialも消す', async () => {
    // S19-1(v2): 照合対象は相手の原文のみ。訳文は音声再生されない(R19)ため
    // マイクへ混入し得ず、含めると同話題同言語のme発言が語彙重なりで誤爆する(V8実証)
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-source',
      text: 'Do you have any pets? What is her name?',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    await flush()
    vi.setSystemTime(201_000)
    pipeline.addSpeakTranscript({
      id: 'st-reverse',
      source: 'Do you have any pets',
      spoken: '',
      isFinal: false
    })
    pipeline.addSpeakTranscript({
      id: 'st-reverse',
      source: 'Do you have any pets',
      spoken: '',
      isFinal: true
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'st-reverse' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'st-reverse')).toBe(false)
  })

  it('相手の訳文との語彙重なりだけではS-T finalを除外しない(同話題の正当なme発言)', async () => {
    // E2E V8退行の再現: remote原文の訳(ja)と語彙が重なるja発言は正当。訳文は照合対象外
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-budget',
      text: 'The quarterly budget review is scheduled for next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    await flush()
    vi.setSystemTime(301_000)
    pipeline.addSpeakTranscript({
      id: 'st-topic',
      source: '来週の金曜日に予算のレビューを行います',
      spoken: 'We will review the budget next Friday.',
      isFinal: true
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'st-topic' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'st-topic')).toBe(true)
  })

  it('採択済みremote原文と一致するme-whisper finalも同じ調停経路で除外する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(250_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-question',
      text: 'Do you have any pets?',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    vi.setSystemTime(251_000)
    listenSessions[1].emit({
      utteranceId: 'me-reverse',
      text: 'Do you have any pets',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'my-me-reverse' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'my-me-reverse')).toBe(
      false
    )
  })

  it('remote音声クロックを最初のイベントで壁時計へアンカーする', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    vi.setSystemTime(310_000)
    listenSessions[0].emit({
      utteranceId: 'clock-1',
      text: 'first',
      isFinal: true,
      lang: 'en',
      speaker: 'S1',
      startMs: 50_000,
      endMs: 50_500
    })
    vi.setSystemTime(330_000)
    listenSessions[0].emit({
      utteranceId: 'clock-2',
      text: 'second',
      isFinal: true,
      lang: 'en',
      speaker: 'S2',
      startMs: 51_000,
      endMs: 51_500
    })

    const segments = sentSegments(send).filter((seg) => seg.id.startsWith('clock-'))
    expect(segments.map((seg) => seg.startMs)).toEqual([10_000, 11_000])
    expect(segments.map((seg) => seg.endMs)).toEqual([10_500, 11_500])
  })
})
