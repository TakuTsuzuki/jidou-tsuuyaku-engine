import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CalendarSourceType, UiLanguage, UserSettings, WritableCalendar } from '@shared/types'
import {
  CALENDAR_TITLE,
  buildCalendarEntry
} from '@shared/calendarEntry'
import type { CalendarAttendee } from '@shared/counterparts'
import type { CalendarCandidateEvent } from '@shared/history'
import { isMeetingEvent, type EventCalendar } from '@shared/myCalendars'
import { config } from './config'
import { swiftHelperNeedsBuild } from './swiftHelper'
import { loadSettings, saveSettings } from './settings'

/**
 * S73/S74-2: 会議ノートを macOS カレンダー(EventKit)の選択先へ予定として残す。
 *
 * 実体は scripts/calendar-apple.swift(→vendor/bin/calendar-apple)の短命プロセス
 * (1 コマンド = 1 プロセス。常駐しない=S33-2 の instance)。
 * 方針(題名・本文)は @shared/calendarEntry の純関数が持ち、ここは helper の呼び出しと
 * 予定 ID の永続化だけを担う。停止処理を待たせず、失敗は 1 行の通知に有界化する(呼び出し側)。
 */

export type CalendarAuthorization = 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined' | 'unknown'

export interface CalendarAccessResult {
  granted: boolean
  authorization: CalendarAuthorization
}

export class CalendarHelperError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'CalendarHelperError'
  }
}

/** helper の 1 コマンド呼び出し(テストから差し替える) */
export type CalendarHelperRunner = (command: string, input?: unknown) => Promise<Record<string, unknown>>

export interface CalendarHelperOptions {
  helperSrc: string
  helperBin: string
  timeoutMs: number
  isPackaged?: boolean
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: CalendarHelperOptions): Promise<void> {
  if (!swiftHelperNeedsBuild({
    helperBin: opts.helperBin,
    helperSrc: opts.helperSrc,
    label: 'calendar-apple',
    isPackaged: opts.isPackaged
  })) return
  buildPromise ??= new Promise<void>((resolve, reject) => {
    mkdirSync(dirname(opts.helperBin), { recursive: true })
    execFile('swiftc', ['-O', opts.helperSrc, '-o', opts.helperBin], (err) =>
      err ? reject(err) : resolve()
    )
  }).finally(() => {
    buildPromise = null
  })
  return buildPromise
}

function parseHelperOutput(stdout: string): Record<string, unknown> {
  const line = stdout.trim().split('\n').filter(Boolean).at(-1) ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new CalendarHelperError('protocol', `calendar-apple returned no JSON: ${line.slice(0, 200)}`)
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new CalendarHelperError('protocol', 'calendar-apple returned a non-object')
  }
  const record = parsed as Record<string, unknown>
  if (typeof record.error === 'string') {
    throw new CalendarHelperError(record.error, String(record.message ?? record.error))
  }
  return record
}

export function createCalendarHelperRunner(opts: CalendarHelperOptions = config.appleCalendar): CalendarHelperRunner {
  // AP-112: unit test から実 helper を起動すると、端末側の TCC 許可要求が積まれて calaccessd が詰まり、
  // 本物のアプリの許可ダイアログまで出なくなった(2026-09-23 実地)。vitest では実 helper を起動しない
  if (process.env.VITEST) {
    return async () => { throw new CalendarHelperError('spawn', 'real calendar helper is disabled under vitest') }
  }
  return async (command, input) => {
    await ensureHelper(opts)
    return new Promise((resolve, reject) => {
      const child = execFile(
        opts.helperBin,
        [command],
        { timeout: opts.timeoutMs, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          // helper は失敗時も stdout へ {"error":..} を出して exit 1 する。JSON があればそれを優先する
          try {
            resolve(parseHelperOutput(String(stdout ?? '')))
          } catch (parseError) {
            if (parseError instanceof CalendarHelperError && parseError.code !== 'protocol') reject(parseError)
            else if (err) reject(new CalendarHelperError('spawn', err.message))
            else reject(parseError)
          }
        }
      )
      if (input !== undefined) {
        child.stdin?.end(JSON.stringify(input))
      } else {
        child.stdin?.end()
      }
    })
  }
}

function asAuthorization(value: unknown): CalendarAuthorization {
  return value === 'fullAccess' || value === 'writeOnly' || value === 'denied' ||
    value === 'restricted' || value === 'notDetermined' ? value : 'unknown'
}

/** 設定 ON の操作に紐づけて OS の許可を求める(notDetermined のときだけダイアログが出る) */
export async function requestCalendarAccess(run: CalendarHelperRunner): Promise<CalendarAccessResult> {
  const result = await run('request-access')
  return { granted: result.granted === true, authorization: asAuthorization(result.authorization) }
}

/**
 * S74-8: 連絡先の許可。カレンダー連携を ON にする操作(と「カレンダーにも残す」)に紐づけて一緒に求める。
 * 拒否されても連携は動く(名前が空の出席者はメールのまま)。
 */
export async function requestContactsAccess(run: CalendarHelperRunner): Promise<{ granted: boolean; authorization: string }> {
  try {
    const result = await run('request-contacts-access')
    return { granted: result.granted === true, authorization: String(result.authorization ?? 'unknown') }
  } catch {
    return { granted: false, authorization: 'unknown' }
  }
}

/**
 * S74-8: 表示名が空の出席者を、連絡先のメール完全一致で補う(owner 2026-09-23「メールアドレスで照合したらいい」)。
 * 読むだけ。許可が無い・helper 失敗・一致なしなら元のまま(名前はメールのまま)。
 */
export async function fillAttendeeNames(run: CalendarHelperRunner, events: OverlappingCalendarEvent[]): Promise<OverlappingCalendarEvent[]> {
  const emails = [...new Set(events.flatMap(event => (event.attendees ?? [])
    .filter(attendee => !attendee.name?.trim() && attendee.email?.trim())
    .map(attendee => attendee.email!.trim().toLocaleLowerCase())))]
  if (emails.length === 0) return events
  let names: Record<string, unknown> = {}
  try {
    const result = await run('contact-names', { emails })
    if (typeof result.names === 'object' && result.names !== null) names = result.names as Record<string, unknown>
  } catch {
    return events
  }
  return events.map(event => ({
    ...event,
    attendees: (event.attendees ?? []).map(attendee => {
      const found = attendee.email ? names[attendee.email.trim().toLocaleLowerCase()] : undefined
      return !attendee.name?.trim() && typeof found === 'string' && found.trim() ? { ...attendee, name: found, nameFrom: 'contacts' as const } : attendee
    })
  }))
}

const CALENDAR_SOURCE_TYPES = new Set<CalendarSourceType>([
  'local', 'calDAV', 'exchange', 'mobileMe', 'subscribed', 'birthdays', 'other'
])

export const APP_CALENDAR_COLOR_HEX = '#2AA7A0'

/** S78: 読み取り専用・委任も含む全イベントカレンダー(「自分のカレンダー」の選択肢と書き込み先の一覧の材料) */
export async function listEventCalendars(run: CalendarHelperRunner): Promise<EventCalendar[]> {
  const result = await run('calendars')
  if (!Array.isArray(result.calendars)) return []
  return result.calendars.flatMap((item): EventCalendar[] => {
    if (typeof item !== 'object' || item === null) return []
    const calendar = item as Record<string, unknown>
    if (typeof calendar.id !== 'string' || !calendar.id || typeof calendar.title !== 'string' ||
      typeof calendar.source !== 'string' || typeof calendar.sourceType !== 'string' ||
      !CALENDAR_SOURCE_TYPES.has(calendar.sourceType as CalendarSourceType)) return []
    return [{
      id: calendar.id,
      title: calendar.title,
      sourceId: typeof calendar.sourceId === 'string' ? calendar.sourceId : '',
      source: calendar.source,
      sourceType: calendar.sourceType as CalendarSourceType,
      isDelegate: calendar.isDelegate === true,
      allowsContentModifications: calendar.allowsContentModifications === true,
      isSubscribed: calendar.isSubscribed === true,
      isDefault: calendar.isDefault === true,
      type: typeof calendar.type === 'string' ? calendar.type : 'other'
    }]
  })
}

/**
 * S74-2: 書き込み先の一覧。EventKit が書き込み可能と判定したカレンダーのうち、他の利用者から委任されたアカウントのものを除く
 * (S78: 議事録がその人のアカウントへ同期するため)。
 */
export async function listCalendars(run: CalendarHelperRunner): Promise<WritableCalendar[]> {
  return (await listEventCalendars(run))
    .filter((calendar) => calendar.allowsContentModifications && !calendar.isDelegate)
    .map((calendar) => ({
      id: calendar.id,
      title: calendar.title,
      source: calendar.source,
      sourceType: calendar.sourceType,
      allowsContentModifications: true as const
    }))
}

export async function ensureAppCalendar(run: CalendarHelperRunner, settings: UserSettings): Promise<string> {
  if (settings.calendarTargetId) return settings.calendarTargetId
  if (settings.appCalendarId) {
    const calendars = await listCalendars(run)
    if (calendars.some((calendar) => calendar.id === settings.appCalendarId)) return settings.appCalendarId
  }
  const result = await run('create-calendar', { title: CALENDAR_TITLE, colorHex: APP_CALENDAR_COLOR_HEX })
  if (typeof result.calendarId !== 'string' || !result.calendarId) {
    throw new CalendarHelperError('protocol', 'calendar-apple returned no calendarId')
  }
  // 呼び出し側の設定は古い写しでありうる(その間に利用者が保存した「自分のカレンダー」等を巻き戻さない)。今の設定へ 1 項目だけ足す
  saveSettings({ ...loadSettings({ deferOpenAiCredential: true }), appCalendarId: result.calendarId }, { updateOpenAiCredentialCache: false })
  return result.calendarId
}

export interface MeetingCalendarSyncInput {
  stamp: string
  meetingId: string
  openerPort: number
  historyTitle: string
  confirmed: boolean
  startMs: number
  endMs: number
  minutes: string
  minutesPath: string | null
  language: UiLanguage
}

export interface SavedCalendarEvent { eventId: string; calendarId: string | null }

export interface MeetingCalendarSyncDeps {
  run: CalendarHelperRunner
  /** history-meta に保存済みの予定 ID(無ければ null) */
  calendarEventOf(stamp: string): SavedCalendarEvent | null
  setCalendarEvent(stamp: string, event: SavedCalendarEvent): void
  targetCalendarId: string
}

export interface MeetingCalendarSyncResult {
  eventId: string
  created: boolean
  title: string
}

export type OverlappingCalendarEvent = CalendarCandidateEvent

/** S74-0: 予定の開始を少し待たずに録り始めることがある(S75 の問いは開始 1 分前から出る) */
export const STARTING_EVENT_LEAD_MS = 60_000

/**
 * S74-0(v4): 録音の開始時点で進行中か、開始直後(STARTING_EVENT_LEAD_MS 以内)に始まる予定のうち、開始が録音の開始に最も近いもの。
 * 並べば短いもの(S78-3。開始時には会議の長さが分からないので、重なりで比べると会議を含む長い枠=午後休・作業ブロックが勝つ)。
 * 予定は関門(listMyMeetingEvents)を通った自分のカレンダーの会議の予定だけ。
 */
export function pickStartingEvent(
  events: readonly OverlappingCalendarEvent[],
  startedWallMs: number
): OverlappingCalendarEvent | null {
  const candidates = events.filter((event) => event.startMs <= startedWallMs + STARTING_EVENT_LEAD_MS && event.endMs > startedWallMs)
  candidates.sort((a, b) =>
    Math.abs(a.startMs - startedWallMs) - Math.abs(b.startMs - startedWallMs) || (a.endMs - a.startMs) - (b.endMs - b.startMs))
  return candidates[0] ?? null
}

/**
 * S74-7(v2): 出席者の正規化。読む予定は利用者が選んだ自分のカレンダーのものだけ(S78-2)なので、カレンダーの持ち主を示す
 * 手掛かりはそのまま利用者を指す(他人のカレンダーでは持ち主=他人になるため、S78 以前はここで同僚が「自分」になった)。
 * EventKit の isCurrentUser だけでは自分を取りこぼす(runlog §3 B9: Google の副カレンダーでは
 * 主催者=カレンダー自身が名前「雑務」で入り isCurrentUser が立たない)。次を自分側(isCurrentUser)として扱う:
 * アカウントのメール(ownerEmail)と一致 / 名前がその予定のカレンダー名と一致 / Google のカレンダー実体
 * (`@group.calendar.google.com`)。会議室・設備(room/resource)は人ではないので落とし、同じメールは 1 人にまとめる。
 */
function parseAttendees(value: unknown, context: { calendar: string; ownerEmail: string }): CalendarAttendee[] {
  if (!Array.isArray(value)) return []
  const lower = (text: string | undefined): string => text?.trim().toLocaleLowerCase() ?? ''
  const seen = new Set<string>()
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const record = item as Record<string, unknown>
    if (typeof record.name !== 'string' && typeof record.email !== 'string') return []
    if (record.type === 'room' || record.type === 'resource') return []
    const name = typeof record.name === 'string' ? record.name : undefined
    const email = typeof record.email === 'string' ? record.email : undefined
    const key = lower(email)
    // Google のカレンダー実体(副カレンダーの主催者=runlog §3 B9、招待されたチームのカレンダー)は人ではない
    if (key.endsWith('@group.calendar.google.com')) return []
    if (key && seen.has(key)) return []
    if (key) seen.add(key)
    const isSelf = record.isCurrentUser === true ||
      (key !== '' && key === lower(context.ownerEmail)) ||
      (lower(name) !== '' && lower(name) === lower(context.calendar))
    return [{
      ...(name !== undefined ? { name } : {}),
      ...(email !== undefined ? { email } : {}),
      isCurrentUser: isSelf,
      ...(record.isOrganizer === true ? { isOrganizer: true } : {}),
      ...(record.status === 'declined' ? { declined: true } : {})
    }]
  })
}

function parseOverlapping(value: unknown): OverlappingCalendarEvent[] {
  if (!Array.isArray(value)) return []
  const events: OverlappingCalendarEvent[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    if (typeof record.title !== 'string' || typeof record.startMs !== 'number' || typeof record.endMs !== 'number') continue
    events.push({
      ...(typeof record.eventId === 'string' ? { eventId: record.eventId } : {}),
      ...(typeof record.calendarId === 'string' && record.calendarId ? { calendarId: record.calendarId } : {}),
      ...(typeof record.url === 'string' && record.url ? { url: record.url } : {}),
      ...(record.canceled === true ? { canceled: true } : {}),
      ...(record.availability === 'free' || record.availability === 'busy' || record.availability === 'tentative' ||
        record.availability === 'unavailable' || record.availability === 'notSupported' ? { availability: record.availability } : {}),
      title: record.title,
      startMs: record.startMs,
      endMs: record.endMs,
      calendar: typeof record.calendar === 'string' ? record.calendar : '',
      allDay: record.allDay === true,
      ...(typeof record.notes === 'string' && record.notes.trim() ? { notes: record.notes } : {}),
      attendees: parseAttendees(record.attendees, {
        calendar: typeof record.calendar === 'string' ? record.calendar : '',
        ownerEmail: typeof record.ownerEmail === 'string' ? record.ownerEmail : ''
      })
    })
  }
  return events
}

/**
 * S78-2: 予定を読む唯一の関門。開始時の候補(S74-0)・議事録生成時(S74-6)・確定シート(S74-3)・会議の問い(S75-1/S75-3)の
 * すべてがここを通り、読む前提もここだけが判定する: 連携 ON・自分のカレンダーが決まっている・許可が fullAccess。
 * どれかが欠ければ何も読まない(許可ダイアログも出さない)。読むのは利用者が選んだ自分のカレンダーだけで、
 * 会議の予定の形(isMeetingEvent)もここで一度だけ判定する。
 */
export async function listMyMeetingEvents(
  run: CalendarHelperRunner,
  window: { startMs: number; endMs: number },
  scope: Pick<UserSettings, 'calendarSync' | 'myCalendarIds'>,
  /** このノートがアプリとして書いた予定(URL・メモの印を保たない同期先でも確実に除く) */
  excludeEventIds: readonly string[] = []
): Promise<OverlappingCalendarEvent[]> {
  const myCalendarIds = scope.myCalendarIds
  if (!scope.calendarSync || !myCalendarIds || myCalendarIds.length === 0) return []
  if ((await run('status')).authorization !== 'fullAccess') return []
  const found = await run('overlapping', {
    startMs: window.startMs,
    endMs: Math.max(window.endMs, window.startMs + 1),
    calendarIds: [...myCalendarIds],
    excludeEventIds: [...excludeEventIds]
  })
  const mine = new Set(myCalendarIds)
  const excluded = new Set(excludeEventIds)
  // helper が絞るが、境界の事実はここでも確かめる(自分のカレンダー以外の予定を 1 件も通さない)
  const events = parseOverlapping(found.events).filter((event) =>
    event.calendarId !== undefined && mine.has(event.calendarId) && !(event.eventId && excluded.has(event.eventId)) && isMeetingEvent(event))
  return fillAttendeeNames(run, events)
}

/**
 * ノート 1 件を選択カレンダーの予定 1 件へ upsert する。
 * 停止時は暫定版(題名に暫定の印)、確定シートを経ると同じ予定を確定版で更新する(owner 2026-09-21)。
 * 同じ stamp の再停止(S72-3)は保存済み ID で同じ予定を更新し、予定が消されていれば作り直す。
 * 既存予定の題名は利用者が紐付けたときだけ使い、自動では借りない。
 */
export async function syncMeetingNoteToCalendar(
  input: MeetingCalendarSyncInput,
  deps: MeetingCalendarSyncDeps
): Promise<MeetingCalendarSyncResult> {
  const entry = buildCalendarEntry(input)
  const existing = deps.calendarEventOf(input.stamp)
  let calendarId = existing?.calendarId ?? deps.targetCalendarId
  let saved: Record<string, unknown>
  try {
    saved = await deps.run('upsert', { eventId: existing?.eventId ?? null, calendarId, ...entry })
  } catch (error) {
    // S74-2(v3): 保存済みのカレンダーが利用者に消されていたら、予定もそこで消えている。
    // 現在の書き込み先へ作り直す(利用者が消した事実はそのまま。孤児は作らない)
    const savedCalendarGone = error instanceof CalendarHelperError && error.code === 'calendar_unavailable' &&
      existing?.calendarId !== undefined && existing.calendarId !== null && existing.calendarId !== deps.targetCalendarId
    if (!savedCalendarGone) throw error
    calendarId = deps.targetCalendarId
    saved = await deps.run('upsert', { eventId: null, calendarId, ...entry })
  }
  const eventId = typeof saved.eventId === 'string' ? saved.eventId : ''
  if (!eventId) throw new CalendarHelperError('protocol', 'calendar-apple returned no eventId')
  deps.setCalendarEvent(input.stamp, { eventId, calendarId })
  return { eventId, created: saved.created === true, title: entry.title }
}

/** 会議の削除(S35-1)に合わせて選択カレンダーの予定も片付ける。無ければ false */
export async function deleteMeetingCalendarEvent(
  run: CalendarHelperRunner,
  eventId: string,
  calendarId: string
): Promise<boolean> {
  const result = await run('delete', { eventId, calendarId })
  return result.deleted === true
}
