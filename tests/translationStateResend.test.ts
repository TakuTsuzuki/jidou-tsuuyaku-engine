import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'
import { upsertTranscriptSegment, applyTranslationUpdate } from '@shared/transcriptTimeline'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import {
  listenSessions,
  resetListenSttMock,
  setListenSttCapabilities,
  setListenSttName
} from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock, translateCalls } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

/**
 * mainが実際に送ったIPC列を、rendererと同じリデューサ
 * (upsertTranscriptSegment / applyTranslationUpdate / REMOVEフィルタ)へ
 * 到着順に流し込み、画面ストアの最終状態を再現する。
 * renderer実装(App.tsx)の購読ハンドラと同一の適用規則であること。
 */
function replayRenderer(send: ReturnType<typeof vi.fn>): TranscriptSegment[] {
  let segments: TranscriptSegment[] = []
  for (const [channel, payload] of send.mock.calls) {
    if (channel === IPC.M2R.TRANSCRIPT) {
      segments = upsertTranscriptSegment(segments, payload as TranscriptSegment)
    } else if (channel === IPC.M2R.TRANSCRIPT_REMOVE) {
      const { id } = payload as { id: string }
      segments = segments.filter((segment) => segment.id !== id)
    } else if (channel === IPC.M2R.TRANSLATION) {
      segments = applyTranslationUpdate(segments, payload as TranslationUpdate)
    }
  }
  return segments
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

describe('S42-1: 翻訳状態の再送が訳文を消さない(7bead0a回帰)', () => {
  it('結合セグメントの確定訳が、翻訳完了後の状態更新を経ても画面に残る(en→zh)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })

    // 2つのfinalがgap<2secで到着 → 1セグメントへ結合され、結合形の全文が再翻訳される
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'We cannot',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 900
    })
    await flush()
    listenSessions[0].emit({
      utteranceId: 'u2',
      text: 'let them have it.',
      isFinal: true,
      lang: 'en',
      startMs: 1500,
      endMs: 2400
    })
    await flush()

    const segments = replayRenderer(send)
    const remote = segments.filter((s) => s.speaker !== 'me')
    expect(remote).toHaveLength(1)
    // 画面ストアの最終状態: 結合全文のzh訳が存在し、状態はdoneのまま
    expect(remote[0].translations?.zh).toBe('zh訳:We cannot let them have it.')
    expect(remote[0].translationStates?.zh).toBe('done')
  })

  it('翻訳完了後にmainが送るのは状態のみの更新で、訳を持たない全量セグメント再送ではない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'hello',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 900
    })
    await flush()

    // TRANSLATION doneより後に、同一idへ「translationsを持たないTRANSCRIPT全量」が
    // 届いてはならない(スプレッドマージで到着済みの訳を消すクラス。AP-33)
    const calls = send.mock.calls
    const doneAt = calls.findIndex(
      ([ch, p]) => ch === IPC.M2R.TRANSLATION && (p as TranslationUpdate).done
    )
    expect(doneAt).toBeGreaterThanOrEqual(0)
    const segId = (calls[doneAt][1] as TranslationUpdate).segmentId
    const wipers = calls
      .slice(doneAt + 1)
      .filter(
        ([ch, p]) =>
          ch === IPC.M2R.TRANSCRIPT &&
          (p as TranscriptSegment).id === segId &&
          (p as TranscriptSegment).translations === undefined
      )
    expect(wipers).toEqual([])
  })
})

describe('S44-1: 速報訳がpartial表示中に流れ、確定で清書に置換される', () => {
  it('partialに暫定訳(state running)が付き、finalでdone訳へ置換される', async () => {
    const { config } = await import('../src/main/config')
    const saved = config.listen.provisional.debounceMs
    config.listen.provisional.debounceMs = 10
    try {
      const send = vi.fn()
      const win = { webContents: { send } } as unknown as BrowserWindow
      const pipeline = new ListenPipeline(() => win)
      await flush()
      await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

      listenSessions[0].emit({
        utteranceId: 'u1',
        text: 'We cannot let them.',
        isFinal: false,
        lang: 'en',
        startMs: 0
      })
      await new Promise((r) => setTimeout(r, 120))

      const provisional = send.mock.calls.filter(
        ([ch, p]) =>
          ch === IPC.M2R.TRANSLATION &&
          (p as TranslationUpdate).state === 'running' &&
          (p as TranslationUpdate).text.length > 0 &&
          !(p as TranslationUpdate).done
      )
      expect(provisional.length).toBeGreaterThan(0)
      expect((provisional[0][1] as TranslationUpdate).text).toBe('ja訳:We cannot let them.')

      listenSessions[0].emit({
        utteranceId: 'u1',
        text: 'We cannot let them.',
        isFinal: true,
        lang: 'en',
        startMs: 0,
        endMs: 1800
      })
      await new Promise((r) => setTimeout(r, 120))

      const segments = replayRenderer(send)
      const remote = segments.filter((s) => s.speaker !== 'me')
      expect(remote).toHaveLength(1)
      expect(remote[0].translations?.ja).toBe('ja訳:We cannot let them.')
      expect(remote[0].translationStates?.ja).toBe('done')
    } finally {
      config.listen.provisional.debounceMs = saved
    }
  })

  it('Appleのvolatileは表示だけ更新し、翻訳はfinalの1回だけ実行する', async () => {
    setListenSttName('apple-speech')
    setListenSttCapabilities({
      supportsAutoLanguage: false,
      ownsEndpointing: true,
      emitsVolatile: true,
      emitsAudioRange: true,
      requiresInstalledAsset: true,
      volatileTranslation: 'final-only',
      lowLatencyFinals: true
    })
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    for (const text of ['We', 'We need', 'We need a budget review']) {
      listenSessions[0].emit({
        utteranceId: 'apple-0', text, isFinal: false, lang: 'en', startMs: 0, endMs: 900
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(translateCalls).toEqual([])
    expect(send.mock.calls.some(
      ([channel, payload]) => channel === IPC.M2R.TRANSCRIPT &&
        (payload as TranscriptSegment).text === 'We need a budget review'
    )).toBe(true)

    listenSessions[0].emit({
      utteranceId: 'apple-0',
      text: 'We need a budget review.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 1_800
    })
    await flush()
    expect(translateCalls).toEqual([
      { text: 'We need a budget review.', targetLang: 'ja' }
    ])
  })
})
