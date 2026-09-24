import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'
import { transcriptAfterNoteChange } from '@shared/transcriptTimeline'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'listen-boundary-test-')) }
})

const calendarMock = vi.hoisted(() => ({
  run: vi.fn(async () => ({ authorization: 'fullAccess' })),
  listOverlappingEvents: vi.fn(async (..._args: Parameters<typeof import('../src/main/calendarSync').listOverlappingEvents>) => [] as Array<Record<string, unknown>>)
}))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
// 字幕翻訳は常に端末内 Apple(S69-2)。本物の翻訳ヘルパーを起動しない(新しいノートの境界は訳の排水を待つ=L13)
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))
vi.mock('../src/main/calendarSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/calendarSync')>()
  return {
    ...actual,
    createCalendarHelperRunner: () => calendarMock.run,
    listOverlappingEvents: calendarMock.listOverlappingEvents
  }
})

import { listenSessions, resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock, setTranslatorStreamFactory } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
  calendarMock.run.mockReset().mockResolvedValue({ authorization: 'fullAccess' })
  calendarMock.listOverlappingEvents.mockReset().mockResolvedValue([])
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('S72: ノート=停止→再開を跨ぐ会議の単位', () => {
  const emitFinal = (session: Pick<(typeof listenSessions)[number], 'emit'>, id: string, text: string, startMs: number): void =>
    session.emit({ utteranceId: id, text, isFinal: true, lang: 'en', startMs, endMs: startMs + 900 })
  const journalOf = (stamp: string): { seq: number; kind: string; meta?: { event?: string } }[] =>
    readFileSync(join(electronMock.userDataDir, 'sessions', stamp, 'segments.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))

  it('S72-1/S72-2: 停止→開始は同じノートを再開し、発言ログ・文脈・ジャーナルを引き継ぐ', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    expect(pipeline.getStatus().note).toBeNull()
    expect(pipeline.hasOpenNote()).toBe(false)

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const first = pipeline.getStatus().note
    expect(first).toMatchObject({ runs: 1 })
    emitFinal(listenSessions[0], 'u1', 'first run', 0)
    await flush()
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)
    await pipeline.stop()

    // 停止中: ノートは開いたまま(履歴除外・再開の対象)、稼働runの印(meetingId)だけ下りる
    expect(pipeline.hasOpenNote()).toBe(true)
    expect(pipeline.currentSessionStamp()).toBe(first!.stamp)
    expect(pipeline.currentMeetingId()).toBeNull()
    expect(pipeline.getStatus().note).toMatchObject({ stamp: first!.stamp, meetingId: first!.meetingId, runs: 1 })
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const second = pipeline.getStatus().note
    expect(second).toMatchObject({ stamp: first!.stamp, meetingId: first!.meetingId, runs: 2 })
    expect(pipeline.currentMeetingId()).toBe(first!.meetingId)
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)
    emitFinal(listenSessions[2], 'u2', 'second run', 60_000) // run2のremote session(0=run1 remote, 1=run1 me)
    await flush()
    expect(pipeline.getStore().finalSegments().map((s) => s.text)).toEqual(['first run', 'second run'])
    await pipeline.stop()

    // 同じフォルダに追記され、seqは連続、run境界のmetaが残る
    const journal = journalOf(first!.stamp)
    expect(journal.map((e) => e.seq)).toEqual(journal.map((_, i) => i + 1))
    const events = journal.filter((e) => e.kind === 'meta').map((e) => e.meta?.event)
    expect(events.filter((e) => e === 'run_stopped')).toHaveLength(2)
    expect(events.filter((e) => e === 'run_resumed')).toHaveLength(1)
    expect(journal.filter((e) => e.kind === 'upsert')).not.toHaveLength(0)
    // S72-3: 派生物は累積セグメントで上書きされる
    const md = readFileSync(join(electronMock.userDataDir, 'transcripts', `${first!.stamp}.md`), 'utf8')
    expect(md).toContain('first run')
    expect(md).toContain('second run')
  })

  it('S72-1: 「新しいノート」(停止中)でノートを閉じ、次の開始は別stampで空から始まる', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const first = pipeline.getStatus().note!
    emitFinal(listenSessions[0], 'u1', 'previous note', 0)
    await flush()
    await pipeline.stop()

    await pipeline.resetThread('meeting-20990101-000000')
    expect(pipeline.hasOpenNote()).toBe(false)
    expect(pipeline.getStatus().note).toBeNull()
    expect(pipeline.currentSessionStamp()).toBeNull()
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const next = pipeline.getStatus().note!
    expect(next.stamp).not.toBe(first.stamp)
    expect(next.meetingId).not.toBe(first.meetingId)
    expect(next.runs).toBe(1)
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    await pipeline.stop()
  })

  it('S72-3: Listen中の「新しいノート」は旧ノートの派生物を残してから新ノートを開く', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const first = pipeline.getStatus().note!
    emitFinal(listenSessions[0], 'u1', 'closed while listening', 0)
    await flush()
    await pipeline.resetThread('meeting-20990101-000001')
    const next = pipeline.getStatus().note!
    expect(next.stamp).toBe('meeting-20990101-000001')
    expect(next.stamp).not.toBe(first.stamp)
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    expect(readFileSync(join(electronMock.userDataDir, 'transcripts', `${first.stamp}.md`), 'utf8'))
      .toContain('closed while listening')
    await pipeline.stop()
  })

  it('S43-3(v2) 前半: 停止間際のin-flight翻訳は、再開した同じノートに残る(監査 B9: 旧テストは後半だけを見ていた)', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    setTranslatorStreamFactory(() => (async function *translate(): AsyncGenerator<string> {
      await gate
      yield '停止間際の訳'
    })())
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const note = pipeline.getStatus().note!.stamp
    emitFinal(listenSessions[0], 'u1', 'said right before stop', 0)
    await flush()
    const stopping = pipeline.stop()
    await flush()
    release()
    await stopping
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().note!.stamp).toBe(note)
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ text: 'said right before stop', translations: { ja: '停止間際の訳' } })
    ])
    await pipeline.stop()
  })

  it('S43-3(v2) 後半: 停止間際のin-flight翻訳は、新しいノートには届かない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    emitFinal(listenSessions[0], 'u1', 'stale translation', 0)
    await pipeline.stop()
    await pipeline.resetThread('meeting-20990101-000002')
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const markerCallCount = send.mock.calls.length
    await flush()
    // 新しいノート開始後に、旧ノートのセグメントIDへのメッセージが届いてはならない
    const leaked = send.mock.calls.slice(markerCallCount).filter(([channel, payload]) => {
      if (channel === IPC.M2R.TRANSLATION) return (payload as TranslationUpdate).segmentId.includes('u1')
      if (channel === IPC.M2R.TRANSCRIPT) return (payload as TranscriptSegment).id.includes('u1')
      return false
    })
    expect(leaked).toEqual([])
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    await pipeline.stop()
  })

  it('S72-7: 逐次通訳(standalone speech)は開いているノートへ追記し、発言ログを消さない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const note = pipeline.getStatus().note!
    emitFinal(listenSessions[0], 'u1', 'meeting run', 0)
    await flush()
    await pipeline.stop()
    const removesBefore = send.mock.calls.filter(([channel]) => channel === IPC.M2R.TRANSCRIPT_REMOVE).length

    pipeline.prepareStandaloneSpeech()
    expect(pipeline.hasStandaloneSpeech()).toBe(true)
    expect(pipeline.currentSessionStamp()).toBe(note.stamp)
    expect(pipeline.currentMeetingId()).toBe(note.meetingId)
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)
    expect(send.mock.calls.filter(([channel]) => channel === IPC.M2R.TRANSCRIPT_REMOVE)).toHaveLength(removesBefore)
    await pipeline.stop()
    expect(pipeline.hasOpenNote()).toBe(true)
    expect(pipeline.getStatus().note).toMatchObject({ stamp: note.stamp })
  })

  it('S72-1: closeNote(終了)はノートを閉じ、再起動相当の次の開始は新規になる', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const first = pipeline.getStatus().note!
    await pipeline.stop()
    await pipeline.closeNote()
    expect(pipeline.hasOpenNote()).toBe(false)
    expect(pipeline.getStatus().note).toBeNull()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().note!.stamp).not.toBe(first.stamp)
    await pipeline.stop()
  })
})

describe('S74-0: 開始時のカレンダー候補を会議文脈に重ねる', () => {
  it('開始時刻を含む候補の出席者を brief に追記し、history-meta に候補として保存する', async () => {
    const now = Date.UTC(2026, 8, 21, 10, 0, 0)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    resetSettingsMock({
      calendarSync: true,
      meetingBrief: { agenda: '', participants: '田中', myRole: '', glossary: [] }
    })
    calendarMock.listOverlappingEvents.mockResolvedValue([{
      eventId: 'source-event', title: '週次同期', calendar: 'Work', allDay: false,
      startMs: now - 5 * 60_000, endMs: now + 30 * 60_000,
      attendees: [{ name: 'Alice', email: 'alice@acme.example', isCurrentUser: false }]
    }])
    const pipeline = new ListenPipeline(() => null)
    pipeline.setBrief({ agenda: '', participants: '田中', myRole: '', glossary: [] })

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush() // S74-0: 読み取りは開始を待たせない(非同期に届く)

    expect(pipeline.getStore().brief).toMatchObject({ agenda: '週次同期', participants: '田中, Alice' })
    const stamp = pipeline.currentSessionStamp()!
    const meta = JSON.parse(readFileSync(join(electronMock.userDataDir, 'history-meta.json'), 'utf8'))
    expect(meta.sessions[stamp].candidateEventId).toBe('source-event')
    await pipeline.stop()
    expect(pipeline.getStore().brief).toMatchObject({ agenda: '週次同期', participants: '田中, Alice' })
  })

  it('S74-0(v3): 再開時は自分が公開した予定 ID を除外して候補を読む(自分の暫定予定を議題にしない)', async () => {
    resetSettingsMock({ calendarSync: true })
    calendarMock.listOverlappingEvents.mockResolvedValue([])
    const pipeline = new ListenPipeline(() => null)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const stamp = pipeline.currentSessionStamp()!
    const metaPath = join(electronMock.userDataDir, 'history-meta.json')
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    meta.sessions[stamp] = { ...(meta.sessions[stamp] ?? {}), calendarEvent: { eventId: 'own-event', calendarId: 'cal-1' } }
    writeFileSync(metaPath, JSON.stringify(meta))
    await pipeline.stop()
    calendarMock.listOverlappingEvents.mockClear()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' }) // 再開
    await flush()
    const excluded = calendarMock.listOverlappingEvents.mock.calls.at(-1)?.[2]
    expect(excluded).toEqual(['own-event'])
    await pipeline.stop()
  })

  it('access_denied でも開始は止まらず、利用者 brief を維持する', async () => {
    resetSettingsMock({ calendarSync: true })
    calendarMock.listOverlappingEvents.mockRejectedValue(Object.assign(new Error('denied'), { code: 'access_denied' }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pipeline = new ListenPipeline(() => null)
    const original = { agenda: '秘密会議', participants: '', myRole: '', glossary: [] }
    pipeline.setBrief(original)

    await expect(pipeline.start({ meetingLang: 'en', myLang: 'ja' })).resolves.toMatchObject({ listening: true })
    expect(pipeline.getStore().brief).toEqual(original)
    expect(warn).toHaveBeenCalledTimes(1)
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

describe('S43-5(v2)/S72-5: ノート境界で発言ログを持ち越さない(renderer規則)', () => {
  const segs = [{ id: 'a', text: 'x', speaker: 'S1', lang: 'ja', startMs: 0, isFinal: true }] as TranscriptSegment[]
  it('stampの変化(別ノート・null)で空にし、同じノートの再開では保持する', () => {
    expect(transcriptAfterNoteChange(segs, null, 'meeting-1')).toEqual([])
    expect(transcriptAfterNoteChange(segs, 'meeting-1', 'meeting-2')).toEqual([])
    expect(transcriptAfterNoteChange(segs, 'meeting-1', null)).toEqual([])
    expect(transcriptAfterNoteChange(segs, 'meeting-1', 'meeting-1')).toBe(segs)
    expect(transcriptAfterNoteChange(segs, undefined, null)).toBe(segs)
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

describe('S74-0(v3) T146 audit: calendar context lifetime guards', () => {
  it('a previous run callback cannot overwrite the resumed run on the same note', async () => {
    resetSettingsMock({ calendarSync: true })
    const pipeline = new ListenPipeline(() => null)
    let oldResolve!: (events: Array<Record<string, unknown>>) => void
    calendarMock.listOverlappingEvents.mockImplementationOnce(() => new Promise(resolve => { oldResolve = resolve }))
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' }); await flush()
    const startMs = Date.now() - 60_000, endMs = Date.now() + 60_000
    await pipeline.stop()
    calendarMock.listOverlappingEvents.mockResolvedValue([{ title: '新候補', calendar: 'Work', startMs, endMs }])
    await pipeline.start(); await flush()
    expect(pipeline.getStore().brief.agenda).toBe('新候補')
    oldResolve([{ title: '旧候補', calendar: 'Work', startMs, endMs }]); await flush()
    expect(pipeline.getStore().brief.agenda).toBe('新候補')
    await pipeline.stop()
  })

  it('saving the unchanged user brief during a run preserves candidate attendees', async () => {
    resetSettingsMock({ calendarSync: true })
    const pipeline = new ListenPipeline(() => null)
    const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
    pipeline.setBrief(brief)
    calendarMock.listOverlappingEvents.mockResolvedValue([{
      title: '顧客会議', calendar: 'Work', startMs: Date.now() - 60_000, endMs: Date.now() + 60_000,
      attendees: [{ name: 'Alice' }]
    }])
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' }); await flush()
    expect(pipeline.getStore().brief.participants).toBe('Alice')
    pipeline.setBrief(brief)
    expect(pipeline.getStore().brief.participants).toBe('Alice')
    await pipeline.stop()
  })
})

describe('L-A5/S60-7: 発言ログの保存に失敗したら、停止は完了でも保存は未完了として残す', () => {
  it('会議フォルダへ追記できないまま停止すると lastMeetingOutcome は complete にならない', async () => {
    const { rmSync } = await import('node:fs')
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const dir = pipeline.currentSessionDir()
    expect(dir).toBeTruthy()
    rmSync(dir!, { recursive: true, force: true }) // 以後の追記は ENOENT で失敗する(ディスク障害の代わり)
    listenSessions[0].emit({ utteranceId: 'u1', text: 'Unsaved line.', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    const status = await pipeline.stop()
    expect(status.listening).toBe(false)
    expect(status.lastMeetingOutcome?.kind).not.toBe('complete')
    expect(status.lastMeetingOutcome?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'artifact', reason: expect.stringMatching(/^meeting-log-unwritten:\d+$/) })
    ]))
  })
})
