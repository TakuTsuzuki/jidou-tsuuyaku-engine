import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranslationUpdate } from '@shared/types'

/**
 * S52-4: retryable翻訳失敗の自動drain。
 * 旧実装はpendingTranslateのdrain契機がrefreshProvidersと言語変更しかなく、
 * API瞬断が回復しても字幕訳がfailedのまま残り、停止時に会議全体が
 * terminal-translation-failedになっていた。retryable失敗を積んだら単一の有界
 * タイマー(config.listen.translator.pendingRetryMs)で既存のdrain処理を呼ぶ。
 */

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'pending-translate-drain-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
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

import { listenSessions, resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import {
  LlmTranslator,
  resetTranslatorMock,
  setTranslatorError,
  translateCalls
} from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'
import { config } from '../src/main/config'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const savedRetryMs = config.listen.translator.pendingRetryMs

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
  config.listen.translator.pendingRetryMs = 60
})

afterEach(() => {
  config.listen.translator.pendingRetryMs = savedRetryMs
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function doneTranslations(send: ReturnType<typeof vi.fn>): TranslationUpdate[] {
  return send.mock.calls
    .filter(([ch, p]) => ch === IPC.M2R.TRANSLATION && (p as TranslationUpdate).done)
    .map(([, p]) => p as TranslationUpdate)
}

describe('S52-4 retryable翻訳失敗の自動drain', () => {
  it('瞬断が回復したら、リトライタイマーが保留訳を自動で確定させる(en→zh=CORE-5)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })

    setTranslatorError(new Error('ECONNRESET')) // retryable(adapter-failed)
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'The budget is final.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 900
    })
    await wait(20)
    expect(doneTranslations(send).filter((u) => u.text.length > 0)).toEqual([])

    // 回復: 次のタイマー発火で自動drainされ、訳がdoneで届く
    setTranslatorError(null)
    await wait(120)
    const done = doneTranslations(send).filter((u) => u.text.length > 0)
    expect(done.some((u) => u.lang === 'zh' && u.text === 'zh訳:The budget is final.')).toBe(true)
    await pipeline.stop()
  })

  it('失敗が続く限り再スケジュールされ、回復後に追い付く(タイマーは畳まれて多重化しない)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    setTranslatorError(new Error('rate limit'))
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'hello',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })
    await wait(20)
    const initialAttempts = translateCalls.length
    await wait(160) // 2周期ぶん失敗を重ねる
    expect(translateCalls.length).toBeGreaterThan(initialAttempts)

    setTranslatorError(null)
    await wait(120)
    const done = doneTranslations(send).filter((u) => u.text.length > 0)
    expect(done.some((u) => u.lang === 'ja' && u.text === 'ja訳:hello')).toBe(true)
    await pipeline.stop()
  })

  it('停止後はタイマーが発火しても旧会議の翻訳を再生しない(世代ガード)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    setTranslatorError(new Error('ECONNRESET'))
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'stale meeting line',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })
    await wait(20)
    await pipeline.stop()
    setTranslatorError(null)
    const attemptsAtStop = translateCalls.length
    await wait(150)
    expect(translateCalls.length).toBe(attemptsAtStop)
  })

  it('スレッド初期化(resetThread)でタイマーとpendingは破棄される', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    setTranslatorError(new Error('ECONNRESET'))
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'before reset',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })
    await wait(20)
    await pipeline.resetThread('2026-08-30-2100')
    setTranslatorError(null)
    const attemptsAtReset = translateCalls.length
    await wait(150)
    expect(translateCalls.length).toBe(attemptsAtReset)
    await pipeline.stop()
  })
})
