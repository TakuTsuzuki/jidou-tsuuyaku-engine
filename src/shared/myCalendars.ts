import { CALENDAR_TITLE, isDayBlockEvent } from './calendarEntry'
import type { CalendarCandidateEvent } from './history'
import type { CalendarSourceType } from './types'

/**
 * S78: 「自分のカレンダー」— 利用者の予定が入っている EventKit カレンダーの集合。予定を読む範囲の唯一の事実。
 *
 * 前提(CORE-0b):
 * - EventKit は、利用者のアカウント内に同期された同僚のカレンダー(Google の「他のカレンダー」)も、委任されたアカウントの
 *   カレンダーも、自分のものと同じ形で返す。その予定の出席者では、カレンダーの持ち主が isCurrentUser になる
 *   (owner 2026-09-28 実地: 同僚の不在予定「代休（9/23）」が会議の予定になった)。アカウント単位では分けられないので
 *   カレンダー単位で持つ。
 * - どれが自分のカレンダーかは利用者が決める。推定(suggestMyCalendarIds)は初期チェックに使うだけで、黙って採用しない
 *   (黙った推定の誤りが事故そのものだったため)。未設定の間は予定を読まない。
 */

/** helper `calendars` の 1 件。読み取り専用・委任も含む */
export interface EventCalendar {
  id: string
  title: string
  sourceId: string
  /** アカウント名(Google・Exchange では多くがメール) */
  source: string
  sourceType: CalendarSourceType
  /** 他の利用者から委任されたアカウント(EKSource.isDelegate) */
  isDelegate: boolean
  allowsContentModifications: boolean
  isSubscribed: boolean
  /** macOS の新規予定の既定カレンダー */
  isDefault: boolean
  /** EKCalendarType: local / calDAV / exchange / subscription / birthday / other */
  type: string
}

export interface CalendarAccountGroup {
  sourceId: string
  source: string
  isDelegate: boolean
  calendars: EventCalendar[]
}

/** 保存値の状態。unset=まだ決めていない / stale=保存したカレンダーに見つからないものがある(アカウントの全同期で ID が変わる=EKCalendar.h) */
export type MyCalendarsStatus = 'unset' | 'stale' | 'ok'

/** 自分のカレンダーの選択肢: アプリの専用カレンダーと誕生日カレンダーは予定の持ち主を表さないので出さない */
export function selectableCalendars(calendars: readonly EventCalendar[], appCalendarId: string | null): EventCalendar[] {
  return calendars.filter((calendar) =>
    calendar.id !== appCalendarId && calendar.title !== CALENDAR_TITLE && calendar.type !== 'birthday')
}

export function groupByAccount(calendars: readonly EventCalendar[]): CalendarAccountGroup[] {
  const groups = new Map<string, CalendarAccountGroup>()
  for (const calendar of calendars) {
    const key = calendar.sourceId || calendar.source
    const group = groups.get(key) ?? { sourceId: calendar.sourceId, source: calendar.source, isDelegate: calendar.isDelegate, calendars: [] }
    group.calendars.push(calendar)
    groups.set(key, group)
  }
  // 委任されたアカウント(他の人のもの)は後ろへ
  return [...groups.values()].sort((a, b) => Number(a.isDelegate) - Number(b.isDelegate))
}

/**
 * 初期チェックの推定。委任でも購読でもないカレンダーのうち、アカウント名と同じ名前のもの(Google の主カレンダーは
 * アカウントのメール名)と、このMac のローカルカレンダー(他の人と共有できない)だけ。
 * 同僚のカレンダーはその人の名前で並ぶ。iCloud の共有カレンダー(家族・チーム)や、既定カレンダーに選ばれた共有カレンダーは
 * 持ち主を示す情報が EventKit に無いので推さない(利用者がチェックする)。
 */
export function suggestMyCalendarIds(calendars: readonly EventCalendar[], appCalendarId: string | null): string[] {
  const lower = (text: string): string => text.trim().toLocaleLowerCase()
  return selectableCalendars(calendars, appCalendarId)
    .filter((calendar) => !calendar.isDelegate && !calendar.isSubscribed && calendar.type !== 'subscription')
    .filter((calendar) =>
      (lower(calendar.title) !== '' && lower(calendar.title) === lower(calendar.source)) ||
      calendar.sourceType === 'local')
    .map((calendar) => calendar.id)
}

export function myCalendarsStatus(saved: readonly string[] | null, calendars: readonly EventCalendar[]): MyCalendarsStatus {
  if (saved === null) return 'unset'
  // 「どれも自分のではない」と決めた空の選択は決定済み(聞き直さない。予定は読まない)
  if (saved.length === 0) return 'ok'
  const existing = new Set(calendars.map((calendar) => calendar.id))
  // 一つでも消えていたら聞き直す(黙って一部の会議を読まなくなるのを防ぐ)
  return saved.every((id) => existing.has(id)) ? 'ok' : 'stale'
}

/**
 * アプリが書いた会議ノートの予定か。印は予定の URL と、メモ先頭の「jido://note/」の行(buildCalendarEntry / composeCalendarNotes)。
 * 書き込み先が利用者のカレンダーでも分かる。Google など URL を保たない同期先があるため、メモの行でも判定する。
 */
export function isAppWrittenEvent(event: { url?: string; notes?: string }): boolean {
  if ((event.url ?? '').startsWith('jido://note/')) return true
  // アプリはメモの 1 行目に「…で開く: jido://note/<ID>」を書く。同期先で CRLF や HTML に変わっても 1 行目で見る
  // (利用者が会議のメモの途中へ貼ったノートのリンクで、その会議を除かない)
  const firstLine = (event.notes ?? '')
    .replace(/<br\s*\/?>|<\/(?:p|div)>/giu, '\n')
    .replace(/<[^>]*>/gu, '')
    .trimStart()
    .split(/\r?\n/u)[0] ?? ''
  return /jido:\/\/note\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.test(firstLine)
}

/**
 * S78: 会議の予定の形。予定を読む関門(listMyMeetingEvents)で一度だけ判定し、呼び出し側では繰り返さない。
 * その日の枠(終日・12 時間以上=S74-9)・題名が無い・取り消された・予定なし扱い(availability=free。勤務場所・参考の枠)・
 * 自分が辞退した・アプリが書いた予定は会議ではない。
 */
export function isMeetingEvent(event: CalendarCandidateEvent): boolean {
  if (isDayBlockEvent(event) || !event.title.trim() || event.canceled === true || event.availability === 'free' || isAppWrittenEvent(event)) return false
  return !(event.attendees ?? []).some((attendee) => attendee.isCurrentUser && attendee.declined)
}

/** S78-4: 「自分のカレンダー」欄と確認シートへ渡す形。未設定・失効なら推定を初期チェックにする */
export interface MyCalendarsView {
  authorization: string
  status: MyCalendarsStatus
  groups: CalendarAccountGroup[]
  /** 画面の初期チェック(保存値のうち今あるもの。未設定・失効なら推定) */
  selected: string[]
  suggested: string[]
}

export function myCalendarsView(
  authorization: string,
  saved: readonly string[] | null,
  calendars: readonly EventCalendar[],
  appCalendarId: string | null
): MyCalendarsView {
  const selectable = selectableCalendars(calendars, appCalendarId)
  const status = myCalendarsStatus(saved, calendars)
  const suggested = suggestMyCalendarIds(calendars, appCalendarId)
  const existing = new Set(selectable.map((calendar) => calendar.id))
  return {
    authorization,
    status,
    groups: groupByAccount(selectable),
    // 失効: 残っている保存値に推定を足して初期チェックにする
    selected: status === 'ok'
      ? (saved ?? []).filter((id) => existing.has(id))
      : [...new Set([...(saved ?? []).filter((id) => existing.has(id)), ...suggested])],
    suggested
  }
}
