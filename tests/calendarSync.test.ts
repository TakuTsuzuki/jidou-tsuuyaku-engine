import { describe, expect, it, vi } from 'vitest'
import {
  CalendarHelperError,
  deleteMeetingCalendarEvent,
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
  historyTitle: '2026-09-21 10:00 の会議',
  startMs: T0,
  endMs: T0 + 50 * MIN,
  minutes: '## 決定\n- A',
  minutesPath: '/p/sessions/meeting-20260921-100000/minutes.md',
  language: 'ja' as const
}

describe('S73-1 予定の upsert(syncMeetingNoteToCalendar)', () => {
  it('初回は overlapping → upsert の順に呼び、返った予定 ID を保存する', async () => {
    const { run, calls } = fakeRunner({
      overlapping: { events: [{ title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work', allDay: false }] },
      upsert: { eventId: 'ev-1', calendar: CALENDAR_TITLE, created: true }
    })
    const d = deps(run)
    const result = await syncMeetingNoteToCalendar(input, d)
    expect(result).toEqual({ eventId: 'ev-1', created: true, title: '📝 週次同期' })
    expect(calls[0]).toEqual(['overlapping', { startMs: T0, endMs: T0 + 50 * MIN, excludeCalendarTitle: CALENDAR_TITLE }])
    const [command, payload] = calls[1] as [string, Record<string, unknown>]
    expect(command).toBe('upsert')
    expect(payload).toMatchObject({
      eventId: null,
      calendarTitle: CALENDAR_TITLE,
      title: '📝 週次同期',
      startMs: T0,
      endMs: T0 + 50 * MIN,
      url: 'file:///p/sessions/meeting-20260921-100000/minutes.md'
    })
    expect(String(payload.notes)).toContain('## 決定')
    expect(d.setEventId).toHaveBeenCalledWith(input.stamp, 'ev-1')
  })

  it('S72-3 再停止: 保存済み ID で同じ予定を更新する', async () => {
    const { run, calls } = fakeRunner({ overlapping: { events: [] }, upsert: { eventId: 'ev-1', created: false } })
    const d = deps(run, 'ev-1')
    await syncMeetingNoteToCalendar({ ...input, endMs: T0 + 90 * MIN }, d)
    expect((calls[1][1] as Record<string, unknown>).eventId).toBe('ev-1')
    expect((calls[1][1] as Record<string, unknown>).endMs).toBe(T0 + 90 * MIN)
    expect((calls[1][1] as Record<string, unknown>).title).toBe('📝 2026-09-21 10:00 の会議')
  })

  it('題名借用の読み取り失敗は書き込みを止めない(access_denied だけは伝える)', async () => {
    const soft = fakeRunner({ overlapping: new CalendarHelperError('protocol', 'broken'), upsert: { eventId: 'ev-2', created: true } })
    await expect(syncMeetingNoteToCalendar(input, deps(soft.run))).resolves.toMatchObject({ eventId: 'ev-2' })
    const denied = fakeRunner({ overlapping: new CalendarHelperError('access_denied', 'calendar access is denied') })
    await expect(syncMeetingNoteToCalendar(input, deps(denied.run))).rejects.toMatchObject({ code: 'access_denied' })
    expect(denied.calls).toHaveLength(1) // upsert まで進まない
  })

  it('helper が予定 ID を返さなければ保存せず失敗にする', async () => {
    const { run } = fakeRunner({ overlapping: { events: [] }, upsert: { created: true } })
    const d = deps(run)
    await expect(syncMeetingNoteToCalendar(input, d)).rejects.toBeInstanceOf(CalendarHelperError)
    expect(d.setEventId).not.toHaveBeenCalled()
  })

  it('CORE-5: 中国語の会議も同じ経路(題名・本文をそのまま渡す)', async () => {
    const { run, calls } = fakeRunner({
      overlapping: { events: [{ title: '周会', startMs: T0, endMs: T0 + 30 * MIN, calendar: 'Work' }] },
      upsert: { eventId: 'ev-zh', created: true }
    })
    await syncMeetingNoteToCalendar({ ...input, minutes: '## 决定\n- 下周发布', language: 'zh-Hans' }, deps(run))
    const payload = calls[1][1] as Record<string, unknown>
    expect(payload.title).toBe('📝 周会')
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
