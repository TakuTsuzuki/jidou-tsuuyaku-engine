import { describe, expect, it, vi } from 'vitest'
import {
  CalendarHelperError,
  deleteMeetingCalendarEvent,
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

function fakeRunner(responses: Record<string, Record<string, unknown> | Error>): { run: CalendarHelperRunner; calls: Array<[string, unknown]> } {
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

function deps(run: CalendarHelperRunner, existingEventId: string | null = null) {
  const setEventId = vi.fn()
  return { run, eventIdOf: () => existingEventId, setEventId }
}

const input = {
  stamp: 'meeting-20260921-100000',
  meetingId: '123e4567-e89b-12d3-a456-426614174000',
  openerPort: 47831,
  historyTitle: '2026-09-21 10:00 の会議',
  startMs: T0,
  endMs: T0 + 50 * MIN,
  minutes: '## 決定\n- A',
  minutesPath: '/p/sessions/meeting-20260921-100000/minutes.md',
  language: 'ja' as const
}

describe('S73-1(v2) 予定の upsert(syncMeetingNoteToCalendar)', () => {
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
      calendarTitle: CALENDAR_TITLE,
      title: '📝 2026-09-21 10:00 の会議 (未確定)',
      startMs: T0,
      endMs: T0 + 50 * MIN,
      url: 'jido://note/123e4567-e89b-12d3-a456-426614174000'
    })
    expect(String(payload.notes)).toContain('http://127.0.0.1:47831/note/123e4567-e89b-12d3-a456-426614174000')
    expect(String(payload.notes)).toContain('## 決定')
    expect(d.setEventId).toHaveBeenCalledWith(input.stamp, 'ev-1')
  })

  it('S72-3 再停止: 保存済み ID で同じ予定を更新する', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-1', created: false } })
    const d = deps(run, 'ev-1')
    await syncMeetingNoteToCalendar({ ...input, endMs: T0 + 90 * MIN }, d)
    expect((calls[0][1] as Record<string, unknown>).eventId).toBe('ev-1')
    expect((calls[0][1] as Record<string, unknown>).endMs).toBe(T0 + 90 * MIN)
    expect((calls[0][1] as Record<string, unknown>).title).toBe('📝 2026-09-21 10:00 の会議 (未確定)')
  })

  it('確定シートを経た upsert は同じ予定を紐付けた題名の確定版へ更新する', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-1', created: false } })
    const d = deps(run, 'ev-1')
    const result = await syncMeetingNoteToCalendar({ ...input, linkedTitle: '週次同期', state: 'confirmed' }, d)
    expect(result.title).toBe('📝 週次同期')
    expect((calls[0][1] as Record<string, unknown>).eventId).toBe('ev-1')
  })

  it('確定シートの候補(listOverlappingEvents)は他カレンダーの予定を返し、壊れた要素は捨てる', async () => {
    const { run, calls } = fakeRunner({
      overlapping: { events: [{
        eventId: 'source-1', title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work',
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
      calendar: 'Work', allDay: false,
      attendees: [
        { name: 'Alice', email: 'alice@example.com', isCurrentUser: false },
        { name: 'Me', email: 'me@example.net', isCurrentUser: true }
      ]
    }])
    expect(calls[0]).toEqual(['overlapping', { startMs: T0, endMs: T0 + 50 * MIN, excludeCalendarTitle: CALENDAR_TITLE }])
  })

  it('helper が予定 ID を返さなければ保存せず失敗にする', async () => {
    const { run } = fakeRunner({ upsert: { created: true } })
    const d = deps(run)
    await expect(syncMeetingNoteToCalendar(input, d)).rejects.toBeInstanceOf(CalendarHelperError)
    expect(d.setEventId).not.toHaveBeenCalled()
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

  it('CORE-5: 中国語の会議も同じ経路(題名・本文をそのまま渡す)', async () => {
    const { run, calls } = fakeRunner({ upsert: { eventId: 'ev-zh', created: true } })
    await syncMeetingNoteToCalendar({ ...input, historyTitle: '周会', minutes: '## 决定\n- 下周发布', language: 'zh-Hans' }, deps(run))
    const payload = calls[0][1] as Record<string, unknown>
    expect(payload.title).toBe('📝 周会 (草稿)')
    expect(String(payload.notes)).toContain('自動通訳くん 会议纪要')
    expect(String(payload.notes)).toContain('下周发布')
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
    await expect(deleteMeetingCalendarEvent(run, 'ev-1')).resolves.toBe(true)
    expect(calls[0]).toEqual(['delete', { eventId: 'ev-1', calendarTitle: CALENDAR_TITLE }])
  })
})

describe('S73-6 設定 calendarSync', () => {
  it('既定は OFF で、boolean 以外の patch は拒否する', () => {
    expect(DEFAULT_SETTINGS.calendarSync).toBe(false)
    expect(parseSettingsPatch({ calendarSync: true })).toEqual({ calendarSync: true })
    expect(parseSettingsPatch({ calendarSync: 'on' })).toBeNull()
  })
})

describe('S74-2 書き込み先カレンダー', () => {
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
    await syncMeetingNoteToCalendar({ ...input, calendarId: 'cal-work' }, deps(upsert.run))
    expect(upsert.calls[0][1]).toMatchObject({ calendarId: 'cal-work', calendarTitle: CALENDAR_TITLE })

    const fallback = fakeRunner({ upsert: { eventId: 'ev-owned', created: true } })
    await syncMeetingNoteToCalendar({ ...input, calendarId: null }, deps(fallback.run))
    expect(fallback.calls[0][1]).toMatchObject({ calendarId: null, calendarTitle: CALENDAR_TITLE })

    const removing = fakeRunner({ delete: { deleted: true } })
    await deleteMeetingCalendarEvent(removing.run, 'ev-work', 'cal-work')
    expect(removing.calls[0]).toEqual(['delete', {
      eventId: 'ev-work', calendarId: 'cal-work', calendarTitle: CALENDAR_TITLE
    }])
  })
})
