import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'
import { applyTranslationUpdate, upsertTranscriptSegment } from '@shared/transcriptTimeline'

/**
 * S66-2: 失敗した訳の一操作再試行。対象segment×言語だけを同じlane・同じprovider選択で
 * 再投入し、成功済み・実行中のsegmentへの再試行はno-opになる。
 */

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'translation-retry-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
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
import { ListenPipeline } from '../src/main/listen'
import { config } from '../src/main/config'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getLlm } from './helpers/llmMock'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

const savedRetryMs = config.listen.translator.pendingRetryMs
let providerText = 'translated fixture'
let providerError: Error | null = null
const create = vi.fn(async (_request: unknown) => {
  if (providerError) throw providerError
  return (async function* () { yield { choices: [{ delta: { content: providerText } }] } })()
})

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({
    local: false, label: 'test-llm', fastModel: 'test-fast',
    client: { chat: { completions: { create } } }
  })
  resetSettingsMock()
  create.mockClear()
  providerText = 'translated fixture'
  providerError = null
  // Keep the S52-4 auto-drain out of the way so the explicit retry is what we observe.
  config.listen.translator.pendingRetryMs = 60 * 60 * 1000
})

afterEach(() => {
  config.listen.translator.pendingRetryMs = savedRetryMs
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function replayRenderer(send: ReturnType<typeof vi.fn>): TranscriptSegment[] {
  let segments: TranscriptSegment[] = []
  for (const [channel, payload] of send.mock.calls) {
    if (channel === IPC.M2R.TRANSCRIPT) {
      segments = upsertTranscriptSegment(segments, payload as TranscriptSegment)
    } else if (channel === IPC.M2R.TRANSLATION) {
      segments = applyTranslationUpdate(segments, payload as TranslationUpdate)
    }
  }
  return segments
}

describe('S60-8 standalone speech records', () => {
  it('opens a separate journal without capture, retaining failed source and its explicit retry', async () => {
    const send = vi.fn()
    const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
    await flush()
    await pipeline.start({ myLang: 'zh', meetingLang: 'en' })
    const previousDir = pipeline.currentSessionDir()!
    pipeline.addSpeakSegment('old-meeting-speech', '旧会議の原文', 'old meeting source')
    await pipeline.stop()
    const previousJournal = readFileSync(join(previousDir, 'segments.jsonl'), 'utf8')
    const captureCount = listenSessions.length

    pipeline.prepareStandaloneSpeech()
    const speechDir = pipeline.currentSessionDir()!
    expect(speechDir).not.toBe(previousDir)
    expect(pipeline.getStore().finalSegments()).toEqual([])
    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'old-meeting-speech' })
    expect(pipeline.getStatus().listening).toBe(false)
    expect(pipeline.aiAudioTarget()).toBeNull()
    pipeline.addSpeakSegment('standalone-failed', '请确认日程。', '', undefined, undefined, {
      kind: 'failed', reason: 'dependency-unavailable', retryable: true
    })
    pipeline.prepareStandaloneSpeech()
    expect(pipeline.currentSessionDir()).toBe(speechDir)
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)
    expect(pipeline.retryTranslation({ segmentId: 'standalone-failed', lang: 'en' })).toMatchObject({ kind: 'retry' })
    await flush()
    expect(pipeline.getStore().finalSegments()[0].translations?.en).toBe(providerText)
    expect(listenSessions).toHaveLength(captureCount)
    expect(pipeline.refreshLiveMinutesNow()).toBe(false)
    getLlm.mockClear()
    await pipeline.stop()
    expect(getLlm).not.toHaveBeenCalled()
    expect(pipeline.currentSessionDir()).toBeNull()
    expect(readFileSync(join(previousDir, 'segments.jsonl'), 'utf8')).toBe(previousJournal)
    const speechJournal = readFileSync(join(speechDir, 'segments.jsonl'), 'utf8')
    expect(speechJournal).toContain('standalone-failed')
    expect(speechJournal).toContain('请确认日程。')
    expect(speechJournal).toContain(providerText)
    expect(speechJournal).not.toContain('old-meeting-speech')
    expect(readFileSync(join(speechDir, 'transcript.md'), 'utf8')).toContain('请确认日程。')
  })

  it('direct meeting start closes the standalone journal before resetting the new meeting', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    pipeline.prepareStandaloneSpeech()
    const speechDir = pipeline.currentSessionDir()!
    pipeline.addSpeakSegment('standalone-source', '独立発話', 'standalone speech')
    await pipeline.start({ myLang: 'ja', meetingLang: 'en' })
    expect(pipeline.hasStandaloneSpeech()).toBe(false)
    expect(pipeline.currentSessionDir()).not.toBe(speechDir)
    expect(pipeline.getStore().finalSegments()).toEqual([])
    expect(readFileSync(join(speechDir, 'segments.jsonl'), 'utf8')).toContain('standalone-source')
    expect(readFileSync(join(speechDir, 'transcript.md'), 'utf8')).toContain('独立発話')
    await pipeline.stop()
  })

  it('does not reopen speech admission while its previous journal is still stopping', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    pipeline.prepareStandaloneSpeech()
    const stopping = pipeline.stop()
    expect(() => pipeline.prepareStandaloneSpeech()).toThrow('meeting-cleanup-pending')
    await stopping
  })
})

describe('S66-2 失敗した訳の一操作再試行(listen lane)', () => {
  it('failedのsegment×言語だけを同じlane・同じ言語で再投入し、画面はfailed→queued→doneを辿る(zh→ja)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })

    providerError = Object.assign(new Error('upstream 503'), { status: 503 })
    listenSessions[0].emit({
      utteranceId: 'u1', text: '我们明天再讨论。', isFinal: true, lang: 'zh', startMs: 0, endMs: 900
    })
    await flush()
    const failed = replayRenderer(send).find((s) => s.speaker !== 'me')
    expect(failed?.translationStates?.ja).toBe('failed')
    expect(failed?.translationOutcomes?.ja).toMatchObject({ kind: 'failed', reason: 'dependency-unavailable' })
    const callsBeforeRetry = create.mock.calls.length

    providerError = null
    providerText = '明日また相談しましょう。'
    const result = pipeline.retryTranslation({ segmentId: failed!.id, lang: 'ja' })
    expect(result).toEqual({ kind: 'retry', segmentId: failed!.id, lang: 'ja' })
    await flush()

    const retried = create.mock.calls.slice(callsBeforeRetry)
    expect(retried).toHaveLength(1)
    expect(retried[0]![0]).toMatchObject({
      model: 'test-fast', stream: true,
      messages: [
        { role: 'system', content: expect.stringContaining('日本語') },
        { role: 'user', content: expect.stringContaining('<utterance>\n我们明天再讨论。\n</utterance>') }
      ]
    })
    const final = replayRenderer(send).find((s) => s.id === failed!.id)
    expect(final?.translationStates?.ja).toBe('done')
    expect(final?.translations?.ja).toBe('明日また相談しましょう。')
    expect(final?.translationOutcomes?.ja).toMatchObject({ kind: 'translated', provider: 'test-llm' })

    // The renderer saw the transition through queued before done.
    const states = send.mock.calls
      .filter(([ch, p]) => ch === IPC.M2R.TRANSLATION && (p as TranslationUpdate).segmentId === failed!.id)
      .map(([, p]) => (p as TranslationUpdate).state)
    const failedAt = states.indexOf('failed')
    const transitions = states.slice(failedAt).filter((state, i, history) => i === 0 || state !== history[i - 1])
    expect(transitions).toEqual(['failed', 'queued', 'running', 'done'])
    await pipeline.stop()
  })

  it('成功済み・実行中・未知のsegmentへの再試行はno-opでprovider呼び出しを増やさない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ko' })
    listenSessions[0].emit({
      utteranceId: 'u1', text: 'Ship it tomorrow.', isFinal: true, lang: 'en', startMs: 0, endMs: 900
    })
    await flush()
    const done = replayRenderer(send)[0]
    expect(done.translationStates?.ko).toBe('done')
    const calls = create.mock.calls.length

    expect(pipeline.retryTranslation({ segmentId: done.id, lang: 'ko' })).toEqual({ kind: 'noop', because: 'done' })
    expect(pipeline.retryTranslation({ segmentId: 'missing', lang: 'ko' })).toEqual({ kind: 'noop', because: 'unknown_segment' })
    expect(pipeline.retryTranslation({ segmentId: done.id, lang: 'auto' })).toEqual({ kind: 'noop', because: 'invalid_request' })
    await flush()
    expect(create.mock.calls.length).toBe(calls)
    await pipeline.stop()
  })

  it('逐次通訳laneの訳失敗はme segmentのfailedとして可視化され、同じ再試行で訳が入る', async () => {
    providerText = '我们明天再讨论。'
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    const undelivered = { effectKey: 'me-u1', kind: 'undelivered', lastFact: 'none', reason: 'provider-not-ready' } as const
    pipeline.addSpeakSegment('me-u1', '明日また相談しましょう', '', undefined, undelivered,
      { kind: 'failed', retryable: true, reason: 'dependency-unavailable' })
    await flush()
    const me = replayRenderer(send).find((s) => s.id === 'me-u1')
    expect(me?.translationStates?.zh).toBe('failed')
    expect(me?.translationOutcomes?.zh).toMatchObject({ kind: 'failed', reason: 'dependency-unavailable' })
    expect(me?.speechOutcome).toEqual(undelivered)

    expect(pipeline.retryTranslation({ segmentId: 'me-u1', lang: 'zh' })).toEqual({ kind: 'retry', segmentId: 'me-u1', lang: 'zh' })
    await flush()
    const retried = replayRenderer(send).find((s) => s.id === 'me-u1')
    expect(retried?.translationStates?.zh).toBe('done')
    expect(retried?.translations?.zh).toBe('我们明天再讨论。')
    expect(retried?.speechOutcome).toEqual(undelivered)
    await pipeline.stop()
  })
})

it('S66 翻訳失敗した復唱も原文を保持し、再試行できる', async () => {
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  const pipeline = new ListenPipeline(() => win)
  await flush()
  await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
  const source = '明日の会議は午後三時から開始します'
  listenSessions[0].emit({ utteranceId: 'remote1', text: source, isFinal: true, lang: 'ja', startMs: 0, endMs: 900 })
  await flush()
  expect(replayRenderer(send).some(segment => segment.text === source && segment.speaker !== 'me')).toBe(true)
  const outcome = { effectKey: 'me-failed1', kind: 'undelivered', lastFact: 'none', reason: 'provider-not-ready' } as const
  pipeline.addSpeakSegment('me-failed1', source, '', undefined, outcome, { kind: 'failed', retryable: true, reason: 'dependency-unavailable' })
  await flush()
  const result = pipeline.retryTranslation({ segmentId: 'me-failed1', lang: 'zh' })
  await pipeline.stop()
  expect(result.kind).toBe('retry')
})
