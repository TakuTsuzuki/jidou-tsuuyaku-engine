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
  listEventCalendars,
  listMyMeetingEvents,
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

/** S78-2: 関門を開ける前提(連携 ON・自分のカレンダー)。許可は fake の status が返す */
const mine = (...myCalendarIds: string[]) => ({ calendarSync: true, myCalendarIds })
const FULL = { status: { authorization: 'fullAccess' } }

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

  it('S78-2 予定を読む関門: 自分のカレンダーだけを helper に渡し、壊れた要素と自分のカレンダー以外の予定を捨てる', async () => {
    const { run, calls } = fakeRunner({ ...FULL,
      overlapping: { events: [{
        eventId: 'source-1', calendarId: 'cal-mine', title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work', notes: '議題: 予算',
        attendees: [
          { name: 'Alice', email: 'alice@example.com', isCurrentUser: false },
          { name: 'Me', email: 'me@example.net', isCurrentUser: true },
          { name: 3 }
        ]
      }, { title: 3 }, {
        // helper が万一返しても、自分のカレンダー以外の予定は通さない
        eventId: 'other', calendarId: 'cal-colleague', title: '同僚の会議', startMs: T0, endMs: T0 + 30 * MIN, calendar: 'Tozuka (Epistra)'
      }] }
    })
    const events = await listMyMeetingEvents(run, { startMs: T0, endMs: T0 + 50 * MIN }, mine('cal-mine'))
    expect(events).toEqual([{
      eventId: 'source-1', calendarId: 'cal-mine', title: '週次同期', startMs: T0, endMs: T0 + 60 * MIN,
      calendar: 'Work', allDay: false, notes: '議題: 予算',
      attendees: [
        { name: 'Alice', email: 'alice@example.com', isCurrentUser: false },
        { name: 'Me', email: 'me@example.net', isCurrentUser: true }
      ]
    }])
    expect(calls).toEqual([['status', undefined], ['overlapping', { startMs: T0, endMs: T0 + 50 * MIN, calendarIds: ['cal-mine'], excludeEventIds: [] }]])
  })

  it('S78-2 連携 OFF・自分のカレンダーが未設定(null)・空なら helper を呼ばず、許可が無ければ予定を読まない', async () => {
    for (const scope of [{ calendarSync: false, myCalendarIds: ['x'] }, { calendarSync: true, myCalendarIds: null }, mine()]) {
      const { run, calls } = fakeRunner({ ...FULL, overlapping: { events: [{ eventId: 'x', calendarId: 'x', title: 'x', startMs: T0, endMs: T0 + MIN, calendar: 'x' }] } })
      await expect(listMyMeetingEvents(run, { startMs: T0, endMs: T0 + MIN }, scope)).resolves.toEqual([])
      expect(calls).toEqual([])
    }
    const denied = fakeRunner({ status: { authorization: 'notDetermined' } })
    await expect(listMyMeetingEvents(denied.run, { startMs: T0, endMs: T0 + MIN }, mine('x'))).resolves.toEqual([])
    expect(denied.calls).toEqual([['status', undefined]])
  })

  it('S78-2 会議の予定の形は関門で一度だけ判定する: その日の枠・題名なし・取り消し・自分の辞退・アプリが書いた予定を除く', async () => {
    const own = (eventId: string, extra: Record<string, unknown>) =>
      ({ eventId, calendarId: 'cal-mine', title: eventId, startMs: T0, endMs: T0 + 30 * MIN, calendar: 'tsuzuki@epistra.jp', ...extra })
    const { run } = fakeRunner({ ...FULL, overlapping: { events: [
      own('会議', {}),
      own('終日', { allDay: true }),
      own('代休（9/23）', { startMs: T0 - 10 * 60 * MIN, endMs: T0 + 14 * 60 * MIN }),
      own('', {}),
      own('取り消し', { canceled: true }),
      own('辞退', { attendees: [{ name: 'Me', email: 'me@x', isCurrentUser: true, status: 'declined' }, { name: 'A', email: 'a@x', isCurrentUser: false }] }),
      own('📝 前の会議 (未確定)', { url: 'jido://note/0c9f1f5e-1111-4222-8333-944455556666' }),
      // Google など URL を保たない同期先: メモ先頭の jido://note/ の行でアプリが書いた予定と分かる
      own('📝 別の会議 (未確定)', { notes: '自動通訳くんで開く: jido://note/0c9f1f5e-1111-4222-8333-944455556667\nブラウザーで開く: http://127.0.0.1:47831/note/x\n\n自動通訳くんの議事録' }),
      // Exchange の CRLF、Web で編集した Google の HTML に変わったメモでも分かる
      own('📝 CRLF', { notes: 'Open in 自動通訳くん: jido://note/0c9f1f5e-1111-4222-8333-944455556668\r\n\r\nMinutes' }),
      own('📝 HTML', { notes: '<a href="jido://note/0c9f1f5e-1111-4222-8333-944455556669">jido://note/0c9f1f5e-1111-4222-8333-944455556669</a><br>' }),
      // このノートが書いた予定は ID でも除く(印の無い同期先)
      own('📝 このノート', { eventId: 'owned-by-this-note' }),
      own('勤務場所', { availability: 'free' })
    ] } })
    const events = await listMyMeetingEvents(run, { startMs: T0, endMs: T0 + MIN }, mine('cal-mine'), ['owned-by-this-note'])
    expect(events.map(event => event.title)).toEqual(['会議'])
  })

  it('S78 事故の再現(2026-09-28): 自分のアカウント内に同期された同僚のカレンダーの不在予定は、自分のカレンダーに選んでいなければ読まない', async () => {
    const helperEvents = [
      { eventId: 'tozuka', calendarId: 'cal-tozuka', title: '代休（9/23）', startMs: T0 - 60 * MIN, endMs: T0 + 3 * 60 * MIN, calendar: 'Tozuka (Epistra)',
        attendees: [{ name: '', email: 'tozuka@epistra.jp', isCurrentUser: true }] },
      { eventId: 'own', calendarId: 'cal-tsuzuki', title: 'MTG w ふなたにさん', startMs: T0, endMs: T0 + 90 * MIN, calendar: 'tsuzuki@epistra.jp', attendees: [] }
    ]
    // helper は calendarIds のカレンダーの予定だけを返す(scripts/calendar-apple.swift の overlapping)
    const run: CalendarHelperRunner = async (command, input) => {
      if (command === 'status') return { authorization: 'fullAccess' }
      if (command !== 'overlapping') return {}
      const ids = new Set((input as { calendarIds: string[] }).calendarIds)
      return { events: helperEvents.filter(event => ids.has(event.calendarId)) }
    }
    const events = await listMyMeetingEvents(run, { startMs: T0, endMs: T0 + 1 }, mine('cal-tsuzuki'))
    expect(events.map(event => event.title)).toEqual(['MTG w ふなたにさん'])
    expect(pickStartingEvent(events, T0)?.title).toBe('MTG w ふなたにさん')
    // 12 時間未満の同僚の予定(S74-9 の規則ではすり抜けた形)でも、同じ関門で読まれない
    expect(events.some(event => event.calendar === 'Tozuka (Epistra)')).toBe(false)
  })

  it('S74-7(v2) 自分側の判定: アカウントのメールを自分側にし、Google のカレンダー実体・会議室・重複は人として数えない', async () => {
    const { run } = fakeRunner({ ...FULL,
      overlapping: { events: [{
        eventId: 'g-1', calendarId: 'cal-zatsumu', title: 'MTG w 都築/川上さん', startMs: T0, endMs: T0 + 60 * MIN, calendar: '雑務', ownerEmail: 'taku@example.jp',
        attendees: [
          { name: '雑務', email: 'abc@group.calendar.google.com', isCurrentUser: false, isOrganizer: true, type: 'person' },
          { name: '', email: 'Taku@example.jp', isCurrentUser: false, type: 'person' },
          { name: '', email: 'kawakami@partner.co.jp', isCurrentUser: false, type: 'person' },
          { name: '', email: 'kawakami@partner.co.jp', isCurrentUser: false, type: 'person' },
          { name: '会議室A', email: 'room-a@resource.calendar.google.com', isCurrentUser: false, type: 'room' }
        ]
      }] }
    })
    const [event] = await listMyMeetingEvents(run, { startMs: T0, endMs: T0 + 50 * MIN }, mine('cal-zatsumu'))
    // 副カレンダー「雑務」の主催者(@group.calendar.google.com)は人ではない(招待されたチームのカレンダーも同じ)
    expect(event.attendees?.map(a => [a.email, a.isCurrentUser])).toEqual([
      ['Taku@example.jp', true],
      ['kawakami@partner.co.jp', false]
    ])
    expect(soleOtherAttendee(event.attendees ?? [])).toMatchObject({ email: 'kawakami@partner.co.jp' })
    expect(soleOtherAttendee([{ email: 'a@x', isCurrentUser: false }, { email: 'b@x', isCurrentUser: false }])).toBeNull()
    expect(soleOtherAttendee([{ email: 'me@x', isCurrentUser: true }])).toBeNull()
  })

  it('S74-8 表示名が空の出席者は連絡先のメール一致で補い、許可なし・失敗なら元のまま', async () => {
    const events = { events: [{ eventId: 'e', calendarId: 'cal-work', title: 'MTG w 川上さん', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'Work',
      attendees: [{ name: '', email: 'Kawakami@Partner.co.jp', isCurrentUser: false }, { name: 'Alice', email: 'alice@example.com', isCurrentUser: false }] }] }
    const ok = fakeRunner({ ...FULL, overlapping: events, 'contact-names': { authorization: 'authorized', names: { 'kawakami@partner.co.jp': '川上 太郎' } } })
    const [event] = await listMyMeetingEvents(ok.run, { startMs: T0, endMs: T0 + MIN }, mine('cal-work'))
    expect(event.attendees?.map(a => [a.name, a.nameFrom])).toEqual([['川上 太郎', 'contacts'], ['Alice', undefined]])
    expect(ok.calls[2]).toEqual(['contact-names', { emails: ['kawakami@partner.co.jp'] }])
    const denied = fakeRunner({ ...FULL, overlapping: events, 'contact-names': { authorization: 'denied', names: {} } })
    expect((await listMyMeetingEvents(denied.run, { startMs: T0, endMs: T0 + MIN }, mine('cal-work')))[0].attendees?.[0].name).toBe('')
    const broken = fakeRunner({ ...FULL, overlapping: events, 'contact-names': new Error('helper crashed') })
    expect((await listMyMeetingEvents(broken.run, { startMs: T0, endMs: T0 + MIN }, mine('cal-work')))[0].attendees?.[0].name).toBe('')
  })

  it('helper が予定 ID を返さなければ保存せず失敗にする', async () => {
    const { run } = fakeRunner({ upsert: { created: true } })
    const d = deps(run)
    await expect(syncMeetingNoteToCalendar(input, d)).rejects.toBeInstanceOf(CalendarHelperError)
    expect(d.setCalendarEvent).not.toHaveBeenCalled()
  })

  it('S74-0(v4): 進行中か開始 1 分以内に始まる予定のうち、開始が録音の開始に最も近いものを選ぶ(その日の枠は関門が先に除く)', () => {
    const events = [
      { title: '早く終わる', startMs: T0 - 10 * MIN, endMs: T0 + 10 * MIN, calendar: 'Work' },
      { title: '本会議', startMs: T0 - 5 * MIN, endMs: T0 + 50 * MIN, calendar: 'Work' },
      { title: '2 分後', startMs: T0 + 2 * MIN, endMs: T0 + 60 * MIN, calendar: 'Work' }
    ]
    expect(pickStartingEvent(events, T0)?.title).toBe('本会議')
  })

  it('S78-3 同僚から招待された午後休の枠や自分の作業ブロックが、その中の実際の会議に勝たない', () => {
    const recording = T0 + MIN
    const events = [
      { title: '戸塚 午後休', startMs: T0 - 60 * MIN, endMs: T0 + 4 * 60 * MIN, calendar: 'tsuzuki@epistra.jp' },
      { title: '作業', startMs: T0 - 60 * MIN, endMs: T0 + 3 * 60 * MIN, calendar: 'tsuzuki@epistra.jp' },
      { title: 'MTG w ふなたにさん', startMs: T0, endMs: T0 + 30 * MIN, calendar: 'tsuzuki@epistra.jp' }
    ]
    expect(pickStartingEvent(events, recording)?.title).toBe('MTG w ふなたにさん')
  })

  it('S78-3 同じ時刻に始まる 1 時間の枠と 30 分の会議なら短い会議を選ぶ(開始時には会議の長さが分からない)', () => {
    const events = [
      { title: '作業枠', startMs: T0, endMs: T0 + 60 * MIN, calendar: 'tsuzuki@epistra.jp' },
      { title: '定例', startMs: T0, endMs: T0 + 30 * MIN, calendar: 'tsuzuki@epistra.jp' }
    ]
    expect(pickStartingEvent(events, T0)?.title).toBe('定例')
  })

  it('S78-3 会議の開始を少し待たずに録り始めても(S75 の問いは開始 1 分前)、直前の移動の予定ではなく会議を選ぶ', () => {
    const events = [
      { title: '移動', startMs: T0 - 30 * MIN, endMs: T0 + 2 * MIN, calendar: 'tsuzuki@epistra.jp' },
      { title: '定例', startMs: T0 + 30_000, endMs: T0 + 30 * MIN, calendar: 'tsuzuki@epistra.jp' }
    ]
    expect(pickStartingEvent(events, T0)?.title).toBe('定例')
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
  it('calendars の書き込み可能な完全レコードだけを返し、委任されたアカウントのものは除く(CORE-5: zh-Hans の題名)', async () => {
    const { run, calls } = fakeRunner({
      calendars: { calendars: [
        { id: 'cal-zh', title: '中国区会议', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true },
        { id: 'readonly', title: 'Birthdays', source: 'Other', sourceType: 'birthdays', allowsContentModifications: false },
        { id: 'delegated', title: 'Tozuka (Epistra)', source: 'tozuka@epistra.jp', sourceType: 'calDAV', isDelegate: true, allowsContentModifications: true },
        { id: 3, title: 'broken', source: 'Other', sourceType: 'other', allowsContentModifications: true }
      ] }
    })
    await expect(listCalendars(run)).resolves.toEqual([
      { id: 'cal-zh', title: '中国区会议', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true }
    ])
    expect(calls).toEqual([['calendars', undefined]])
  })

  it('S78 listEventCalendars は読み取り専用・委任も含めて事実をそのまま返す', async () => {
    const { run } = fakeRunner({
      calendars: { calendars: [
        { id: 'own', title: 'tsuzuki@epistra.jp', sourceId: 'src-g', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
          allowsContentModifications: true, isSubscribed: false, isDefault: true, type: 'calDAV' },
        { id: 'ro', title: '日本の祝日', sourceId: 'src-g', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', allowsContentModifications: false }
      ] }
    })
    await expect(listEventCalendars(run)).resolves.toEqual([
      { id: 'own', title: 'tsuzuki@epistra.jp', sourceId: 'src-g', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
        allowsContentModifications: true, isSubscribed: false, isDefault: true, type: 'calDAV' },
      { id: 'ro', title: '日本の祝日', sourceId: 'src-g', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
        allowsContentModifications: false, isSubscribed: false, isDefault: false, type: 'other' }
    ])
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
