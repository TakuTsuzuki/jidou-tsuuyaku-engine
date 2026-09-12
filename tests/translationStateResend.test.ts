import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'
import { upsertTranscriptSegment, applyTranslationUpdate } from '@shared/transcriptTimeline'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'transcript-display-test-')) }
})
vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/helperProcesses', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/helperProcesses')>(),
  getMtLane: () => new LlmTranslator(null)
}))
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
import { LlmTranslator, resetTranslatorMock, setTranslatorError, setTranslatorStreamFactory, translateCalls } from './helpers/translatorMock'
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
  it('Stop drains final results before withdrawing leftover drafts from both lanes', async () => {
    const send = vi.fn()
    const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    const remote=listenSessions[0], me=listenSessions[1]
    remote.emit({utteranceId:'a',text:'The review is tomorrow.',isFinal:false,lang:'en',startMs:0,endMs:1000})
    me.emit({utteranceId:'tail',text:'这是暂定内容',isFinal:false,lang:'zh',startMs:0,endMs:1000})
    remote.close.mockImplementation(async () => {
      remote.emit({utteranceId:'a',text:'The review is tomorrow.',isFinal:true,lang:'en',startMs:0,endMs:1000})
      remote.emit({utteranceId:'a',text:'The review is',isFinal:false,lang:'en',startMs:0,endMs:900})
      remote.emit({utteranceId:'tail',text:'tomorrow.',isFinal:false,lang:'en',startMs:900,endMs:1100})
    })
    expect(replayRenderer(send).filter(segment=>!segment.isFinal)).toHaveLength(2)
    await pipeline.stop()
    const shown=replayRenderer(send)
    expect(shown.map(segment=>segment.text)).toEqual(['The review is tomorrow.'])
    expect(shown[0].isFinal).toBe(true)
    expect(shown[0].translationStates?.zh).toBe('done')
    expect(pipeline.getStore().finalSegments().map(segment=>segment.id)).toEqual(shown.map(segment=>segment.id))
  })

  it('独立した確定原文の訳が、翻訳完了後の状態更新を経ても画面に残る(en→zh)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })

    // 近接したfinalも原文IDを保持し、各原文と訳の対応を維持する。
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
    expect(remote).toHaveLength(2)
    expect(remote.map(s => s.translations?.zh)).toEqual(['zh訳:We cannot','zh訳:let them have it.'])
    expect(remote.map(s => s.translationStates?.zh)).toEqual(['done','done'])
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

describe('S3-8: 段落確定後の原文は結合・翻訳を待たない', () => {
  it.each([
    ['remote', 'en', 'ja', 'First paragraph.', 'Next paragraph', false],
    ['remote', 'en', 'ja', 'First paragraph.', 'Next paragraph', true],
    ['me', 'zh', 'en', '请确认预算。', '我们下周讨论', false],
    ['me', 'zh', 'en', '请确认预算。', '我们下周讨论', true]
  ] as const)('%s %s→%s: %s / %s (translation blocked=%s)', async (track, source, target, firstText, nextText, blocked) => {
    vi.useFakeTimers()
    let release!: () => void
    const translationReady = new Promise<void>((resolve) => { release = resolve })
    setTranslatorStreamFactory(async function* () {
      if (blocked) await translationReady
      yield 'translated'
    })
    setListenSttName('apple-speech')
    setListenSttCapabilities({
      supportsAutoLanguage: false, ownsEndpointing: true, emitsVolatile: true,
      emitsAudioRange: true, requiresInstalledAsset: true,
      volatileTranslation: 'final-only', lowLatencyFinals: true
    })
    const send = vi.fn()
    const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
    await flush()
    await pipeline.start(track === 'remote'
      ? { meetingLang: source, myLang: target }
      : { meetingLang: target, myLang: source })
    try {
      const session = listenSessions[track === 'remote' ? 0 : 1]
      session.emit({ utteranceId: 'first', text: firstText, isFinal: true,
        lang: source, startMs: 0, endMs: 1800 })
      await flush()
      const first = replayRenderer(send)[0]
      expect(first.translationStates?.[target]).toBe(blocked ? 'running' : 'done')
      for (const text of [nextText, nextText + (source === 'zh' ? '详细计划' : ' with more details')]) {
        session.emit({ utteranceId: 'next', text, isFinal: false,
          lang: source, startMs: 1800, endMs: 3500 })
        // タイマーも翻訳promiseも進めず、IPCを実renderer reducerへ適用する。
        const visible = replayRenderer(send)
        expect(visible).toHaveLength(2)
        expect(visible[0]).toEqual(first)
        expect(visible[1]).toMatchObject({ text, isFinal: false })
        expect(pipeline.getStore().finalSegments()).toHaveLength(1)
      }
      expect(translateCalls).toHaveLength(1) // Appleの速報翻訳は有効化しない
      session.emit({ utteranceId: 'next', text: nextText, isFinal: true,
        lang: source, startMs: 1800, endMs: 3800 })
      const finals = replayRenderer(send)
      expect(finals).toHaveLength(2) // 各暫定行を同じIDのfinalへ置換する
      expect(finals[0]).toEqual(first)
      expect(finals[1]).toMatchObject({isFinal:true,text:nextText})
    } finally {
      release()
      await flush()
      await pipeline.stop()
    }
  })
})

// 実機のみ: JIDO_TEST_APPLE_TRANSCRIPT=1 npm test -- tests/translationStateResend.test.ts
it.skipIf(process.env.JIDO_TEST_APPLE_TRANSCRIPT !== '1')('S3-8: 合成連続音声→実Apple STT→Listen→rendererの原文到達', async () => {
  const { AppleSpeechStt } = await import('../src/main/pipeline/stt/appleSpeech')
  const { config } = await import('../src/main/config')
  const { ensureFixture, readPcm16 } = await import('../scripts/lib/fixtures')
  const { shouldMerge } = await import('../src/shared/segmentMerge')
  const { performance } = await import('node:perf_hooks')
  const pcm = readPcm16(ensureFixture(electronMock.userDataDir, 'continuous-en.wav', 'Samantha',
    'The quarterly budget review is scheduled for next Friday. Please send the revised numbers before the meeting. We also need to discuss the project schedule and confirm the next steps. The engineering team will present the results and answer any questions.'))
  setListenSttName('apple-speech')
  const send = vi.fn()
  const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
  await flush()
  let eligiblePartials = 0
  let maxDeliveryMs = 0
  let firstFinalAt: number | null = null
  let firstFollowingPartialAt: number | null = null
  let nextFinalAt: number | null = null
  const errors: Error[] = []
  const started = performance.now()
  let session: Awaited<ReturnType<InstanceType<typeof AppleSpeechStt>['start']>> | null = null
  try {
    session = await new AppleSpeechStt({ ...config.appleStt, isPackaged: false }).start({
      language: 'en', sampleRate: 16000, channel: 'remote',
      onError: (error) => { errors.push(error) },
      onEvent: (event) => {
        const at = performance.now()
        const before = replayRenderer(send)
        const previous = before.filter((segment) => segment.isFinal).at(-1)
        const mergeable = !event.isFinal && previous && shouldMerge(previous, {
          id: event.utteranceId, speaker: event.speaker ?? 'S1', lang: event.lang ?? 'en',
          text: event.text, startMs: event.startMs, endMs: event.endMs
        })
        listenSessions[0].emit(event)
        if (event.isFinal) {
          if (firstFinalAt === null) firstFinalAt = at - started
          else if (nextFinalAt === null) nextFinalAt = at - started
        }
        if (mergeable) {
          eligiblePartials++
          if (firstFollowingPartialAt === null) firstFollowingPartialAt = at - started
          expect(replayRenderer(send).some((segment) => !segment.isFinal && segment.text === event.text)).toBe(true)
          maxDeliveryMs = Math.max(maxDeliveryMs, performance.now() - at)
        }
      }
    })
    setListenSttCapabilities(session.capabilities)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const all = Buffer.concat([pcm, Buffer.alloc(16000 * 2)])
    for (let offset = 0; offset < all.length; offset += 1600) {
      session.sendAudio(all.subarray(offset, offset + 1600))
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await session.close()
    session = null
    expect(errors).toEqual([])
    expect(eligiblePartials).toBeGreaterThan(0)
    expect(maxDeliveryMs).toBeLessThan(100)
    console.log(JSON.stringify({ eligiblePartials, maxDeliveryMs, firstFinalAt, firstFollowingPartialAt, nextFinalAt }))
  } finally {
    await session?.close()
    await pipeline.stop()
  }
}, 90_000)


it('S42-1 a source correction clears the obsolete translation even when replacement translation fails', async () => {
  const send = vi.fn()
  const pipeline = new ListenPipeline(() => ({webContents:{send}}) as unknown as BrowserWindow)
  await flush()
  await pipeline.start({meetingLang:'en',myLang:'ja'})
  const event={utteranceId:'amount',isFinal:true,lang:'en',startMs:0,endMs:900}
  listenSessions[0].emit({...event,text:'ten thousand dollars'})
  await flush()
  expect(replayRenderer(send)[0].translations?.ja).toBe('ja訳:ten thousand dollars')
  setTranslatorError(new Error('replacement unavailable'))
  listenSessions[0].emit({...event,text:'one hundred thousand dollars'})
  await flush()
  const revised=replayRenderer(send)[0]
  expect(revised.text).toBe('one hundred thousand dollars')
  expect(revised.translations?.ja).toBeUndefined()
  expect(revised.translationStates?.ja).toBe('failed')
})

it('does not retain a draft arriving after close timeout during translation drain', async () => {
  vi.useFakeTimers()
  const send = vi.fn()
  const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
  await flush()
  await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
  await flush()
  let releaseTranslation!: () => void
  const translationReady = new Promise<void>(resolve => { releaseTranslation = resolve })
  setTranslatorStreamFactory(async function* () { await translationReady; yield '审查在明天。' })
  const remote = listenSessions[0]
  remote.emit({utteranceId:'a',text:'The review is tomorrow.',isFinal:true,lang:'en',startMs:0,endMs:1000})
  await flush()
  expect(translateCalls.length).toBeGreaterThan(0)
  remote.close.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 2600)))
  const stopping = pipeline.stop()
  await vi.advanceTimersByTimeAsync(2100)
  remote.emit({utteranceId:'tail',text:'tomorrow.',isFinal:false,lang:'en',startMs:900,endMs:1100})
  releaseTranslation()
  await vi.advanceTimersByTimeAsync(600)
  await stopping
  expect(replayRenderer(send).filter(segment => !segment.isFinal)).toEqual([])
})

it('does not translate a late partial for an accepted final that had no earlier provisional state', async () => {
  const send = vi.fn()
  const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
  await flush()
  await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
  await flush()
  const remote = listenSessions[0]
  remote.emit({utteranceId:'a',text:'Do not cancel the launch.',isFinal:true,lang:'en',speaker:'S1',startMs:0,endMs:1000})
  await flush()
  remote.emit({utteranceId:'b',text:'The budget is ready.',isFinal:true,lang:'en',speaker:'S2',startMs:1100,endMs:2000})
  await flush()
  const before = replayRenderer(send).find(segment => segment.text === 'Do not cancel the launch.')!
  remote.emit({utteranceId:'a',text:'Cancel the launch.',isFinal:false,lang:'en',speaker:'S1',startMs:0,endMs:900})
  await flush()
  const after = replayRenderer(send).find(segment => segment.id === before.id)!
  const translationsBeforeStop = { ...after.translations }
  await pipeline.stop()
  expect(translationsBeforeStop).toEqual(before.translations)
})
