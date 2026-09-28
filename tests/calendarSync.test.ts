import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electronMock = vi.hoisted(() => ({ userDataDir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

import { soleOtherAttendee } from '../src/shared/counterparts'
import {
  CalendarHelperError,
  deleteMeetingCalendarEvent,
  ensureAppCalendar,
  listCalendars,
  listOverlappingEvents,
  pickStartingEvent,
  requestCalendarAccess,
  syncMeetingNoteToCalendar,
  type CalendarHelperRunner
} from '../src/main/calendarSync'
import { CALENDAR_TITLE } from '../src/shared/calendarEntry'
import { parseSettingsPatch } from '../src/main/settings'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const T0 = Date.UTC(2026, 8, 21, 1, 0, 0)
const MIN = 60_000

beforeEach(() => {
  electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'calendar-sync-test-'))
})

function fakeRunner(responses: Partial<Record<string, Record<string, unknown> | Error>>): { run: CalendarHelperRunner; calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = []
  const run: CalendarHelperRunner = async (command, input) => {
    calls.push([command, input])
    const response = responses[command]
    if (response instanceof Error) throw response
    if (!response) throw new Error(`unexpected command ${command}`)
    return response
  }
  return { run, calls }
}

function deps(run: CalendarHelperRunner, existing: { eventId: string; calendarId: string | null } | null = null) {
  const setCalendarEvent = vi.fn()
  return { run, calendarEventOf: () => existing, setCalendarEvent, targetCalendarId: 'cal-owned' }
}

const input = {
  stamp: 'meeting-20260921-100000',
  meetingId: '123e4567-e89b-12d3-a456-426614174000',
  openerPort: 47831,
  historyTitle: '2026-09-21 10:00 の会議',
  confirmed: false,
  startMs: T0,
  endMs: T0 + 50 * MIN,
  minutes: '## 決定\n- A',
  minutesPath: '/p/sessions/meeting-20260921-100000/minutes.md',
  language: 'ja' as const
}

describe('S73-1(v3) 予定の upsert(syncMeetingNoteToCalendar)', () => {
  it('停止時は overlapping を呼ばず暫定版を upsert し、返った予定 ID を保存する(既存予定の題名を勝手に借りない)', async () => {
    const { run, calls } = fakeRunner({
      overlapping: { events: [{ title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work', allDay: false }] },
      upsert: { eventId: 'ev-1', calendar: CALENDAR_TITLE, created: true }
    })
    const d = deps(run)
    const result = await syncMeetingNoteToCalendar(input, d)
    expect(result).toEqual({ eventId: 'ev-1', created: true, title: '📝 2026-09-21 10:00 の会議 (未確定)' })
    expect(calls).toHaveLength(1)
    const [command, payload] = calls[0] as [string, Record<string, unknown>]
    expect(command).toBe('upsert')
    expect(payload).toMatchObject({
      eventId: null,
      calendarId: 'cal-owned',
      title: '📝 2026-09-21 10:00 の会議 (未確定)',
      startMs: T0,
      endMs: T0 + 50 * MIN,
      url: 'jido://note/123e4567-e89b-12d3-a456-426614174000'
    })
    expect(String(payload.notes)).toContain('http://127.0.0.1:47831/note/123e4567-e89b-12d3-a456-426614174000')
    expect(String(payload.notes)).toContain('## 決定')
    expect(d.setCalendarEvent).toHaveBeenCalledWith(input.stamp, { eventId: 'ev-1', calendarId: 'cal-owned' })
  })

  it('S72-3 再停止: 保存済み ID で同じ予定を更新する', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-1', created: false } })
    const d = deps(run, { eventId: 'ev-1', calendarId: 'cal-original' })
    await syncMeetingNoteToCalendar({ ...input, endMs: T0 + 90 * MIN }, d)
    expect((calls[0][1] as Record<string, unknown>).eventId).toBe('ev-1')
    expect((calls[0][1] as Record<string, unknown>).calendarId).toBe('cal-original')
    expect((calls[0][1] as Record<string, unknown>).endMs).toBe(T0 + 90 * MIN)
    expect((calls[0][1] as Record<string, unknown>).title).toBe('📝 2026-09-21 10:00 の会議 (未確定)')
  })

  it('確定版も既存予定の題名を借らず履歴題名を使う', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-1', created: false } })
    const d = deps(run, { eventId: 'ev-1', calendarId: 'cal-owned' })
    const result = await syncMeetingNoteToCalendar({ ...input, confirmed: true }, d)
    expect(result.title).toBe('📝 2026-09-21 10:00 の会議')
    expect((calls[0][1] as Record<string, unknown>).eventId).toBe('ev-1')
  })

  it('確定シートの候補(listOverlappingEvents)は他カレンダーの予定を返し、壊れた要素は捨てる', async () => {
    const { run, calls } = fakeRunner({
      overlapping: { events: [{
        eventId: 'source-1', title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work', notes: '議題: 予算',
        attendees: [
          { name: 'Alice', email: 'alice@example.com', isCurrentUser: false },
          { name: 'Me', email: 'me@example.net', isCurrentUser: true },
          { name: 3 }
        ]
      }, { title: 3 }] }
    })
    const events = await listOverlappingEvents(run, { startMs: T0, endMs: T0 + 50 * MIN })
    expect(events).toEqual([{
      eventId: 'source-1', title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN,
      calendar: 'Work', allDay: false, notes: '議題: 予算',
      attendees: [
        { name: 'Alice', email: 'alice@example.com', isCurrentUser: false },
        { name: 'Me', email: 'me@example.net', isCurrentUser: true }
      ]
    }])
    expect(calls[0]).toEqual(['overlapping', { startMs: T0, endMs: T0 + 50 * MIN, excludeEventIds: [] }])
  })

  it('S74-7 自分側の判定: アカウントのメール・カレンダー名の主催者・Google カレンダー実体を自分側にし、会議室と重複を落とす', async () => {
    const { run } = fakeRunner({
      overlapping: { events: [{
        eventId: 'g-1', title: 'MTG w 都築/川上さん', startMs: T0, endMs: T0 + 60 * MIN, calendar: '雑務', ownerEmail: 'taku@example.jp',
        attendees: [
          { name: '雑務', email: 'abc@group.calendar.google.com', isCurrentUser: false, isOrganizer: true, type: 'person' },
          { name: '', email: 'Taku@example.jp', isCurrentUser: false, type: 'person' },
          { name: '', email: 'kawakami@partner.co.jp', isCurrentUser: false, type: 'person' },
          { name: '', email: 'kawakami@partner.co.jp', isCurrentUser: false, type: 'person' },
          { name: '会議室A', email: 'room-a@resource.calendar.google.com', isCurrentUser: false, type: 'room' }
        ]
      }] }
    })
    const [event] = await listOverlappingEvents(run, { startMs: T0, endMs: T0 + 50 * MIN })
    expect(event.attendees?.map(a => [a.email, a.isCurrentUser])).toEqual([
      ['abc@group.calendar.google.com', true],
      ['Taku@example.jp', true],
      ['kawakami@partner.co.jp', false]
    ])
    expect(soleOtherAttendee(event.attendees ?? [])).toMatchObject({ email: 'kawakami@partner.co.jp' })
    expect(soleOtherAttendee([{ email: 'a@x', isCurrentUser: false }, { email: 'b@x', isCurrentUser: false }])).toBeNull()
    expect(soleOtherAttendee([{ email: 'me@x', isCurrentUser: true }])).toBeNull()
  })

  it('S74-8 表示名が空の出席者は連絡先のメール一致で補い、許可なし・失敗なら元のまま', async () => {
    const events = { events: [{ eventId: 'e', title: 'MTG w 川上さん', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work',
      attendees: [{ name: '', email: 'Kawakami@Partner.co.jp', isCurrentUser: false }, { name: 'Alice', email: 'alice@example.com', isCurrentUser: false }] }] }
    const ok = fakeRunner({ overlapping: events, 'contact-names': { authorization: 'authorized', names: { 'kawakami@partner.co.jp': '川上 太郎' } } })
    const [event] = await listOverlappingEvents(ok.run, { startMs: T0, endMs: T0 + MIN })
    expect(event.attendees?.map(a => [a.name, a.nameFrom])).toEqual([['川上 太郎', 'contacts'], ['Alice', undefined]])
    expect(ok.calls[1]).toEqual(['contact-names', { emails: ['kawakami@partner.co.jp'] }])
    const denied = fakeRunner({ overlapping: events, 'contact-names': { authorization: 'denied', names: {} } })
    expect((await listOverlappingEvents(denied.run, { startMs: T0, endMs: T0 + MIN }))[0].attendees?.[0].name).toBe('')
    const broken = fakeRunner({ overlapping: events, 'contact-names': new Error('helper crashed') })
    expect((await listOverlappingEvents(broken.run, { startMs: T0, endMs: T0 + MIN }))[0].attendees?.[0].name).toBe('')
  })

  it('helper が予定 ID を返さなければ保存せず失敗にする', async () => {
    const { run } = fakeRunner({ upsert: { created: true } })
    const d = deps(run)
    await expect(syncMeetingNoteToCalendar(input, d)).rejects.toBeInstanceOf(CalendarHelperError)
    expect(d.setCalendarEvent).not.toHaveBeenCalled()
  })

  it('S74-0: 開始時刻を含む非終日予定のうち 60 分窓との重なりが最大のものを選ぶ', () => {
    const events = [
      { title: '終日', startMs: T0 - MIN, endMs: T0 + 120 * MIN, calendar: 'Work', allDay: true },
      { title: '早く終わる', startMs: T0 - 10 * MIN, endMs: T0 + 10 * MIN, calendar: 'Work' },
      { title: '本会議', startMs: T0 - 5 * MIN, endMs: T0 + 90 * MIN, calendar: 'Work' },
      { title: '開始後', startMs: T0 + MIN, endMs: T0 + 60 * MIN, calendar: 'Work' }
    ]
    expect(pickStartingEvent(events, T0)?.title).toBe('本会議')
  })

  it('S74-9: 0:00〜24:00 の時間指定の予定(Google の「不在」)を開始時の候補にしない', () => {
    const dayOff = { title: '代休（9/23）', startMs: T0 - 10 * 60 * MIN, endMs: T0 + 14 * 60 * MIN, calendar: 'Tozuka (Epistra)' }
    expect(pickStartingEvent([dayOff], T0)).toBeNull()
    expect(pickStartingEvent([dayOff, { title: '本会議', startMs: T0 - 5 * MIN, endMs: T0 + 30 * MIN, calendar: 'Work' }], T0)?.title).toBe('本会議')
  })

  it('CORE-5: 中国語の会議も同じ経路(題名・本文をそのまま渡す)', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-zh', created: true } })
    await syncMeetingNoteToCalendar({ ...input, historyTitle: '周会', minutes: '## 决定\n- 下周发布', language: 'zh-Hans' }, deps(run))
    const payload = calls[0][1] as Record<string, unknown>
    expect(payload.title).toBe('📝 周会 (草稿)')
    expect(String(payload.notes)).toContain('自動通訳くん 会议纪要')
    expect(String(payload.notes)).toContain('下周发布')
  })
})

describe('S74-2(v3) 保存済みカレンダーが消えたとき', () => {
  it('upsert が calendar_unavailable なら現在の書き込み先へ作り直し、新しい組を保存する', async () => {
    const calls: Array<[string, unknown]> = []
    const run: CalendarHelperRunner = async (command, input) => {
      calls.push([command, input])
      const payload = input as { calendarId?: string }
      if (command === 'upsert' && payload.calendarId === 'gone') throw new CalendarHelperError('calendar_unavailable', 'calendar is missing or read-only')
      return { eventId: 'ev-new', created: true }
    }
    const setCalendarEvent = vi.fn()
    const result = await syncMeetingNoteToCalendar(input, {
      run, calendarEventOf: () => ({ eventId: 'ev-old', calendarId: 'gone' }), setCalendarEvent, targetCalendarId: 'target'
    })
    expect(result.eventId).toBe('ev-new')
    expect(calls.map(([c, i]) => [c, (i as { calendarId?: string; eventId?: string | null }).calendarId, (i as { eventId?: string | null }).eventId]))
      .toEqual([['upsert', 'gone', 'ev-old'], ['upsert', 'target', null]])
    expect(setCalendarEvent).toHaveBeenCalledWith(input.stamp, { eventId: 'ev-new', calendarId: 'target' })
  })

  it('書き込み先そのものが無効なときは作り直さず失敗を伝える', async () => {
    const run: CalendarHelperRunner = async () => { throw new CalendarHelperError('calendar_unavailable', 'missing') }
    await expect(syncMeetingNoteToCalendar(input, {
      run, calendarEventOf: () => null, setCalendarEvent: vi.fn(), targetCalendarId: 'target'
    })).rejects.toMatchObject({ code: 'calendar_unavailable' })
  })
})

describe('S73-1 許可と削除', () => {
  it('request-access の結果を型に畳み、未知の値は unknown にする', async () => {
    const granted = fakeRunner({ 'request-access': { granted: true, authorization: 'fullAccess' } })
    await expect(requestCalendarAccess(granted.run)).resolves.toEqual({ granted: true, authorization: 'fullAccess' })
    const odd = fakeRunner({ 'request-access': { granted: 'yes', authorization: 'whatever' } })
    await expect(requestCalendarAccess(odd.run)).resolves.toEqual({ granted: false, authorization: 'unknown' })
  })

  it('削除はアプリ所有カレンダーを指定して呼ぶ', async () => {
    const { run, calls } = fakeRunner({ delete: { deleted: true } })
    await expect(deleteMeetingCalendarEvent(run, 'ev-1', 'cal-owned')).resolves.toBe(true)
    expect(calls[0]).toEqual(['delete', { eventId: 'ev-1', calendarId: 'cal-owned' }])
  })
})

describe('S73-6 設定 calendarSync', () => {
  it('S73-6(v3) 既定は ON で、boolean 以外の patch は拒否する', () => {
    expect(DEFAULT_SETTINGS.calendarSync).toBe(true)
    expect(parseSettingsPatch({ calendarSync: true })).toEqual({ calendarSync: true, calendarSyncDecided: true })
    expect(parseSettingsPatch({ calendarSync: 'on' })).toBeNull()
  })
})

describe('S74-2(v3) 書き込み先カレンダー', () => {
  it('calendars の書き込み可能な完全レコードだけを返す(CORE-5: zh-Hans の題名)', async () => {
    const { run, calls } = fakeRunner({
      calendars: { calendars: [
        { id: 'cal-zh', title: '中国区会议', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true },
        { id: 'readonly', title: 'Birthdays', source: 'Other', sourceType: 'birthdays', allowsContentModifications: false },
        { id: 3, title: 'broken', source: 'Other', sourceType: 'other', allowsContentModifications: true }
      ] }
    })
    await expect(listCalendars(run)).resolves.toEqual([
      { id: 'cal-zh', title: '中国区会议', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true }
    ])
    expect(calls).toEqual([['calendars', undefined]])
  })

  it('upsert/delete に明示 calendarId を渡し、null は従来契約を保つ', async () => {
    const upsert = fakeRunner({ upsert: { eventId: 'ev-work', created: true } })
    await syncMeetingNoteToCalendar(input, { ...deps(upsert.run), targetCalendarId: 'cal-work' })
    expect(upsert.calls[0][1]).toMatchObject({ calendarId: 'cal-work' })

    const removing = fakeRunner({ delete: { deleted: true } })
    await deleteMeetingCalendarEvent(removing.run, 'ev-work', 'cal-work')
    expect(removing.calls[0]).toEqual(['delete', {
      eventId: 'ev-work', calendarId: 'cal-work'
    }])
  })

  it.each([
    {
      name: '利用者選択を最優先する',
      settings: { ...DEFAULT_SETTINGS, calendarTargetId: 'cal-user', appCalendarId: 'cal-app' },
      responses: {},
      expected: 'cal-user',
      expectedCommands: []
    },
    {
      name: '専用 ID が実在すれば再利用する(CORE-5: zh-Hans 名カレンダーも同じ)',
      settings: { ...DEFAULT_SETTINGS, appCalendarId: 'cal-zh' },
      responses: { calendars: { calendars: [{ id: 'cal-zh', title: '中国区会议', source: 'iCloud', sourceType: 'calDAV', allowsContentModifications: true }] } },
      expected: 'cal-zh',
      expectedCommands: ['calendars']
    },
    {
      name: '専用 ID が消失していれば作り直す',
      settings: { ...DEFAULT_SETTINGS, appCalendarId: 'cal-gone' },
      responses: { calendars: { calendars: [] }, 'create-calendar': { calendarId: 'cal-new' } },
      expected: 'cal-new',
      expectedCommands: ['calendars', 'create-calendar']
    },
    {
      name: '専用 ID が未保存なら作成する',
      settings: { ...DEFAULT_SETTINGS },
      responses: { 'create-calendar': { calendarId: 'cal-first' } },
      expected: 'cal-first',
      expectedCommands: ['create-calendar']
    }
  ])('$name', async ({ settings, responses, expected, expectedCommands }) => {
    const { run, calls } = fakeRunner(responses)
    await expect(ensureAppCalendar(run, settings)).resolves.toBe(expected)
    expect(calls.map(([command]) => command)).toEqual(expectedCommands)
    const create = calls.find(([command]) => command === 'create-calendar')
    if (create) {
      expect(create[1]).toEqual({ title: CALENDAR_TITLE, colorHex: '#2AA7A0' })
      const saved = JSON.parse(readFileSync(join(electronMock.userDataDir, 'settings.json'), 'utf8'))
      expect(saved).toMatchObject({ calendarTargetId: null, appCalendarId: expected })
    }
  })
})
