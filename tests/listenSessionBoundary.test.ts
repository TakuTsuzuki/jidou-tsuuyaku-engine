import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'
import { transcriptAfterListeningChange } from '@shared/transcriptTimeline'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'listen-boundary-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/inkdown', () => ({
  inkdownStatus: () => ({ available: false, vaultPath: null }),
  saveMinutesToFolder: vi.fn(),
  saveMinutesToInkdown: vi.fn()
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
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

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

describe('S43-3: 録音セッション境界の完全リセット(停止→開始)', () => {
  it('前セッションの確定セグメントと文脈は、新セッションのstoreへ持ち越されない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'previous meeting',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 900
    })
    await flush()
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)
    await pipeline.stop()

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    // ContextStore・latestFinalSegmentsが空=前会議の文脈が翻訳プロンプトへ漏れない
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    await pipeline.stop()
  })

  it('停止間際のin-flight翻訳は、新セッションのUI・storeへ届かない(世代ガード)', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    // emit直後にflushせず停止→再開始: 翻訳ジョブはin-flightのまま世代を跨ぐ
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: 'stale translation',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 900
    })
    const stalePromise = pipeline.stop()
    await stalePromise
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const markerCallCount = send.mock.calls.length
    await flush()

    // 新セッション開始後に、旧セッションのセグメントIDへのメッセージが届いてはならない
    const leaked = send.mock.calls.slice(markerCallCount).filter(([channel, payload]) => {
      if (channel === IPC.M2R.TRANSLATION) {
        return (payload as TranslationUpdate).segmentId.includes('u1')
      }
      if (channel === IPC.M2R.TRANSCRIPT) {
        return (payload as TranscriptSegment).id.includes('u1')
      }
      return false
    })
    expect(leaked).toEqual([])
    // storeへの再挿入もない
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    await pipeline.stop()
  })
})

describe('S43-4: meレーンの表示時刻はListen開始起点の壁時計へアンカーされる', () => {
  it('me finalのstartMsが音声クロック生値でなく壁時計相対になる', async () => {
    // Dateだけをfakeし、開始→発話の間に壁時計を10秒進める。
    // 旧実装(音声クロック生値)なら40msのまま、S43-4のアンカーなら約10秒になる
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1_000_000)
      const send = vi.fn()
      const win = { webContents: { send } } as unknown as BrowserWindow
      const pipeline = new ListenPipeline(() => win)
      await flush()
      await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
      vi.setSystemTime(1_010_000)
      listenSessions[1]?.emit({
        utteranceId: 'm1',
        text: 'こんにちは',
        isFinal: true,
        lang: 'ja',
        startMs: 40,
        endMs: 900
      })
      await flush()
      const meSegs = send.mock.calls
        .filter(([ch]) => ch === IPC.M2R.TRANSCRIPT)
        .map(([, p]) => p as TranscriptSegment)
        .filter((s) => s.speaker === 'me')
      expect(meSegs.length).toBeGreaterThan(0)
      // アンカー式: startMs + (eventWall - startMs) - startedWallMs = 経過壁時計 = 10秒
      expect(meSegs[0].startMs).toBe(10_000)
      await pipeline.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('S43-5: 録音開始遷移で発言ログを持ち越さない(renderer規則)', () => {
  const seg = { id: 'a', speaker: 'S1', lang: 'en', text: 'x', isFinal: true, startMs: 0 }
  it('false→trueで空にし、それ以外は保持する', () => {
    const segs = [seg as TranscriptSegment]
    expect(transcriptAfterListeningChange(segs, false, true)).toEqual([])
    expect(transcriptAfterListeningChange(segs, true, true)).toBe(segs)
    expect(transcriptAfterListeningChange(segs, true, false)).toBe(segs)
    expect(transcriptAfterListeningChange(segs, false, false)).toBe(segs)
  })
})

describe('S46: 同一言語ペア=議事録モード(翻訳なしで両chを書き起こす)', () => {
  it('ja/jaで相手ch・自分chとも受理され、翻訳は一切走らない', async () => {
    const { translateCalls } = await import('./helpers/translatorMock')
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'ja', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'r1',
      text: '次の議題に移ります。',
      isFinal: true,
      lang: 'ja',
      startMs: 0,
      endMs: 1500
    })
    listenSessions[1]?.emit({
      utteranceId: 'm1',
      text: '承知しました。',
      isFinal: true,
      lang: 'ja',
      startMs: 100,
      endMs: 1200
    })
    await flush()
    await new Promise((r) => setTimeout(r, 50))

    const finals = pipeline.getStore().finalSegments()
    expect(finals.map((s) => s.text)).toEqual(
      expect.arrayContaining(['次の議題に移ります。', '承知しました。'])
    )
    // 同一言語: 翻訳ターゲットが空=清書も速報も発行されない(議事録モード)
    expect(translateCalls).toEqual([])
    const translations = send.mock.calls.filter(([ch]) => ch === IPC.M2R.TRANSLATION)
    expect(translations).toEqual([])
  })
})
