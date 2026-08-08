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
