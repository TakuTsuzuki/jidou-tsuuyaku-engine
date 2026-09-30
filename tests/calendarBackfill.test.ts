import { describe, expect, it, vi } from 'vitest'

// ensureAppCalendar は作成した専用カレンダー ID を settings へ保存する。実ファイルへ書かない
vi.mock('../src/main/settings', () => ({ saveSettings: vi.fn(), loadSettings: vi.fn() }))
import {
  listCalendarBackfill,
  readNoteCalendarContext,
  runCalendarBackfill,
  syncNoteToCalendarNow,
  type CalendarBackfillDeps,
  type MinutesSessionFiles
} from '../src/main/minutesConfirm'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const NOW = Date.UTC(2026, 8, 23, 6)
const DAY = 86_400_000

function session(stamp: string, t0WallMs: number, minutesMd = '## 決定\n- 来週リリース'): MinutesSessionFiles {
  return {
    meetingJson: JSON.stringify({ formatVersion: 1, meetingId: `id-${stamp}`, stamp, t0WallMs }),
    segmentsJsonl: JSON.stringify({ v: 1, seq: 1, at: 0, kind: 'upsert', segment: { id: 's1', speaker: 'S1', text: 'はい', startMs: 0, endMs: 30 * 60_000, isFinal: true, language: 'ja', translations: {} } }),
    minutesMd
  }
}

const SESSIONS: Record<string, MinutesSessionFiles> = {
  'meeting-20260923-100000': session('meeting-20260923-100000', NOW - 4 * 3_600_000),
  'meeting-20260922-100000': session('meeting-20260922-100000', NOW - DAY),
  'meeting-20260801-100000': session('meeting-20260801-100000', NOW - 53 * DAY),
  'meeting-20260920-100000': session('meeting-20260920-100000', NOW - 3 * DAY, ''),
  'meeting-20260921-100000': session('meeting-20260921-100000', NOW - 2 * DAY),
  'meeting-20260923-120000': session('meeting-20260923-120000', NOW - 3_600_000)
}

function deps(overrides: Partial<CalendarBackfillDeps> = {}): CalendarBackfillDeps & { synced: Array<Record<string, unknown>> } {
  const synced: Array<Record<string, unknown>> = []
  const events = new Map<string, { eventId: string; calendarId: string | null }>([
    ['meeting-20260921-100000', { eventId: 'already', calendarId: 'cal' }]
  ])
  return {
    sessionDir: stamp => `/sessions/${stamp}`,
    readSession: async stamp => SESSIONS[stamp],
    run: async command => command === 'status' ? { authorization: 'fullAccess' } : {},
    sync: async (input, d) => {
      synced.push({ ...input, targetCalendarId: d.targetCalendarId })
      d.setCalendarEvent(input.stamp, { eventId: `ev-${input.stamp}`, calendarId: d.targetCalendarId })
      return { eventId: `ev-${input.stamp}`, created: true, title: '📝' }
    },
    settings: { ...DEFAULT_SETTINGS, calendarSync: true, calendarTargetId: 'cal-work', uiLanguage: 'ja' },
    calendarEventOf: stamp => events.get(stamp) ?? null,
    setCalendarEvent: (stamp, event) => { events.set(stamp, event) },
    candidateEventIdOf: () => null,
    linkedEventOf: () => null,
    linkedNoneOf: () => false,
    confirmedAtOf: stamp => stamp === 'meeting-20260922-100000' ? '2026-09-22T02:00:00.000Z' : null,
    setLinkedEvent: vi.fn(),
    setConfirmedAt: vi.fn(),
    rename: vi.fn(),
    historyDisplayTitle: stamp => `題名 ${stamp}`,
    openerPort: 47_831,
    listStamps: () => [...Object.keys(SESSIONS), 'not-a-stamp'],
    isDeleted: () => false,
    activeStamp: () => 'meeting-20260923-120000',
    nowMs: () => NOW,
    synced,
    ...overrides
  }
}

describe('S73-7 連携前の会議を遡ってカレンダーへ残す', () => {
  it('候補は直近30日・議事録あり・予定なし・録音中でないノートだけで、新しい順', async () => {
    const found = await listCalendarBackfill(deps())
    expect(found.map(c => c.stamp)).toEqual(['meeting-20260923-100000', 'meeting-20260922-100000'])
    expect(found[0].title).toBe('題名 meeting-20260923-100000')
  })

  it('連携 OFF なら候補も書き込みも 0', async () => {
    const d = deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: false, uiLanguage: 'ja' } })
    expect(await listCalendarBackfill(d)).toEqual([])
    expect(await runCalendarBackfill(['meeting-20260923-100000'], d)).toEqual({ written: 0, failed: 0 })
    expect(d.synced).toHaveLength(0)
  })

  it('確定済みは確定版、未確定は暫定版で書き、再実行しても二重に作らない', async () => {
    const d = deps()
    const stamps = (await listCalendarBackfill(d)).map(c => c.stamp)
    expect(await runCalendarBackfill(stamps, d)).toEqual({ written: 2, failed: 0 })
    expect(d.synced.map(s => [s.stamp, s.confirmed, s.targetCalendarId])).toEqual([
      ['meeting-20260923-100000', false, 'cal-work'],
      ['meeting-20260922-100000', true, 'cal-work']
    ])
    expect(await runCalendarBackfill(stamps, d)).toEqual({ written: 0, failed: 0 })
    expect(await listCalendarBackfill(d)).toEqual([])
  })

  it('候補外(既に予定あり・録音中・不正な値)を渡されても書かない', async () => {
    const d = deps()
    await runCalendarBackfill(['meeting-20260921-100000', 'meeting-20260923-120000', '../etc', 42], d)
    expect(d.synced).toHaveLength(0)
  })

  it('専用カレンダーは 1 回だけ作る(設定の写しが古くても重複作成しない)', async () => {
    const run = vi.fn(async (command: string) => command === 'status'
      ? { authorization: 'fullAccess' }
      : command === 'create-calendar' ? { calendarId: 'app-cal' } : {})
    const d = deps({ run, settings: { ...DEFAULT_SETTINGS, calendarSync: true, calendarTargetId: null, appCalendarId: null, uiLanguage: 'ja' } })
    await runCalendarBackfill(['meeting-20260923-100000', 'meeting-20260922-100000'], d)
    expect(run.mock.calls.filter(([command]) => command === 'create-calendar')).toHaveLength(1)
    expect(d.synced.map(s => s.targetCalendarId)).toEqual(['app-cal', 'app-cal'])
  })

  it('許可が無ければ書かずに理由を返し、1 件の失敗で残りを止めない', async () => {
    expect(await runCalendarBackfill(['meeting-20260923-100000'], deps({ run: async () => ({ authorization: 'denied' }) })))
      .toEqual({ written: 0, failed: 0, message: 'denied' })
    let calls = 0
    const d = deps({ sync: async (input) => { calls += 1; if (calls === 1) throw new Error('calendar_unavailable'); return { eventId: 'x', created: true, title: input.stamp } } })
    expect(await runCalendarBackfill(['meeting-20260923-100000', 'meeting-20260922-100000'], d))
      .toEqual({ written: 1, failed: 1, message: 'calendar_unavailable' })
  })
})

describe('S73-8 詳細議事録を開いているノートの予定へ書く', () => {
  it('連携 OFF なら書かずに off を返す(画面で有効化を聞く)', async () => {
    const d = deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: false, uiLanguage: 'ja' } })
    await expect(syncNoteToCalendarNow('meeting-20260923-100000', '# 詳細', d)).resolves.toBe('off')
    expect(d.synced).toHaveLength(0)
  })

  it('詳細議事録の本文で upsert し、既に予定があるノートも同じ予定を更新する', async () => {
    const d = deps()
    await expect(syncNoteToCalendarNow('meeting-20260921-100000', '# 詳細議事録', d)).resolves.toBe('written')
    expect(d.synced[0]).toMatchObject({ stamp: 'meeting-20260921-100000', minutes: '# 詳細議事録', confirmed: false, targetCalendarId: 'cal-work' })
  })

  it('本文が無ければ保存済みの minutes.md を使い、会議メタが無ければ no_note', async () => {
    const d = deps()
    await syncNoteToCalendarNow('meeting-20260922-100000', null, d)
    expect(d.synced[0]).toMatchObject({ minutes: '## 決定\n- 来週リリース', confirmed: true })
    const none = deps({ readSession: async () => ({ meetingJson: null, segmentsJsonl: '', minutesMd: '' }) })
    await expect(syncNoteToCalendarNow('meeting-20260922-100000', null, none)).resolves.toBe('no_note')
  })
})

describe('S74-6 議事録生成時にノートの予定を読む', () => {
  const event = (eventId: string, startMs: number, endMs: number, extra: Record<string, unknown> = {}) =>
    ({ eventId, calendarId: 'cal-mine', title: eventId, startMs, endMs, calendar: 'Work', allDay: false, attendees: [], ...extra })
  const T = NOW - 4 * 3_600_000
  const withMine = (d: ReturnType<typeof deps>, myCalendarIds: string[] | null = ['cal-mine']): ReturnType<typeof deps> =>
    ({ ...d, settings: { ...d.settings, myCalendarIds } })

  it('利用者の紐付け → 開始時の候補 → 重なり最大の予定。読むのは自分のカレンダーだけ', async () => {
    const calls: unknown[] = []
    const run = async (command: string, input?: unknown) => {
      if (command === 'status') return { authorization: 'fullAccess' }
      calls.push(input)
      return { events: [
        event('allday', T - 3_600_000, T + 86_400_000, { allDay: true }),
        event('short', T, T + 5 * 60_000),
        event('long', T, T + 30 * 60_000, { notes: '議題: 予算', attendees: [{ name: 'Alice', email: 'a@example.com', isCurrentUser: false }] })
      ] }
    }
    const d = withMine(deps({ run, calendarEventOf: () => ({ eventId: 'mine', calendarId: 'cal' }) }))
    await expect(readNoteCalendarContext('meeting-20260923-100000', d)).resolves.toMatchObject({ eventId: 'long', notes: '議題: 予算' })
    expect(calls[0]).toMatchObject({ calendarIds: ['cal-mine'] })
    await expect(readNoteCalendarContext('meeting-20260923-100000', { ...d, candidateEventIdOf: () => 'short' }))
      .resolves.toMatchObject({ eventId: 'short' })
    await expect(readNoteCalendarContext('meeting-20260923-100000', {
      ...d, candidateEventIdOf: () => 'short', linkedEventOf: () => ({ eventId: 'long', title: 'long', calendar: 'Work' })
    })).resolves.toMatchObject({ eventId: 'long' })
  })

  it('S78-3: 利用者が「紐付けない」を選んだノートには予定を使わない(開始時の推定にも戻らない)', async () => {
    const run = async (command: string) => command === 'status'
      ? { authorization: 'fullAccess' }
      : { events: [event('auto', T, T + 30 * 60_000)] }
    await expect(readNoteCalendarContext('meeting-20260923-100000', withMine(deps({ run, candidateEventIdOf: () => 'auto', linkedNoneOf: () => true })))).resolves.toBeNull()
  })

  it('S78-3: 紐付けた予定が見つからない(消えた・別のカレンダーへ移った)ときは推定で置き換えない', async () => {
    const run = async (command: string) => command === 'status'
      ? { authorization: 'fullAccess' }
      : { events: [event('auto', T, T + 30 * 60_000)] }
    await expect(readNoteCalendarContext('meeting-20260923-100000', withMine(deps({
      run, candidateEventIdOf: () => 'auto', linkedEventOf: () => ({ eventId: 'gone', title: '消えた予定', calendar: 'Work' })
    })))).resolves.toBeNull()
  })

  it('S78-2: 自分のカレンダーが未設定なら予定を読まない', async () => {
    const run = vi.fn(async () => ({ authorization: 'fullAccess' }))
    await expect(readNoteCalendarContext('meeting-20260923-100000', withMine(deps({ run }), null))).resolves.toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('S74-9: 開始時に保存した候補が 12 時間以上の予定でも、議事録の文脈に使わない', async () => {
    const run = async (command: string) => command === 'status'
      ? { authorization: 'fullAccess' }
      : { events: [event('dayoff', T - 10 * 3_600_000, T + 14 * 3_600_000, { title: '代休（9/23）' })] }
    await expect(readNoteCalendarContext('meeting-20260923-100000', withMine(deps({ run, candidateEventIdOf: () => 'dayoff' })))).resolves.toBeNull()
  })

  it('許可が無ければダイアログを出さず null', async () => {
    const run = vi.fn(async () => ({ authorization: 'notDetermined' }))
    await expect(readNoteCalendarContext('meeting-20260923-100000', withMine(deps({ run })))).resolves.toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
