import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickMatchingEvent } from '@shared/calendarEntry'
import { myCalendarsStatus } from '@shared/myCalendars'
import { foldMeetingSession } from '@shared/meetingLog'
import type { LinkedEvent, MinutesConfirmRequest, MinutesConfirmResult } from '@shared/minutesRecord'
import type { UiLanguage, UserSettings } from '@shared/types'
import {
  ensureAppCalendar,
  listEventCalendars,
  listMyMeetingEvents,
  syncMeetingNoteToCalendar,
  type CalendarHelperRunner,
  type MeetingCalendarSyncInput,
  type MeetingCalendarSyncResult,
  type OverlappingCalendarEvent,
  type SavedCalendarEvent
} from './calendarSync'
import { runForNote } from './noteQueue'

export interface MinutesSessionFiles {
  meetingJson: string | null
  segmentsJsonl: string
  minutesMd: string
}

export interface MinutesConfirmDeps {
  sessionDir(stamp: string): string
  readSession(stamp: string): Promise<MinutesSessionFiles>
  run: CalendarHelperRunner
  sync(input: MeetingCalendarSyncInput, deps: {
    run: CalendarHelperRunner
    calendarEventOf(stamp: string): SavedCalendarEvent | null
    setCalendarEvent(stamp: string, event: SavedCalendarEvent): void
    targetCalendarId: string
  }): Promise<MeetingCalendarSyncResult>
  settings: UserSettings & { uiLanguage: UiLanguage }
  calendarEventOf(stamp: string): SavedCalendarEvent | null
  setCalendarEvent(stamp: string, event: SavedCalendarEvent): void
  candidateEventIdOf(stamp: string): string | null
  linkedEventOf(stamp: string): LinkedEvent | null
  /** S78-3: 利用者が「紐付けない」を選んだか */
  linkedNoneOf(stamp: string): boolean
  confirmedAtOf(stamp: string): string | null
  setLinkedEvent(stamp: string, linkedEvent: LinkedEvent | 'none' | null): void
  setConfirmedAt(stamp: string, confirmedAt: string): void
  rename(stamp: string, title: string): void
  historyDisplayTitle(stamp: string, language: UiLanguage): string
  openerPort: number
}

export async function readMinutesSession(sessionDir: string): Promise<MinutesSessionFiles> {
  const optional = async (name: string): Promise<string | null> => {
    try { return await readFile(join(sessionDir, name), 'utf8') } catch { return null }
  }
  return {
    meetingJson: await optional('meeting.json'),
    segmentsJsonl: (await optional('segments.jsonl')) ?? '',
    minutesMd: (await optional('minutes.md')) ?? ''
  }
}

function meetingWindow(files: MinutesSessionFiles): { meetingId: string; window: { startMs: number; endMs: number } } | null {
  const folded = foldMeetingSession(files.segmentsJsonl, files.meetingJson)
  const meta = folded.meetingMeta
  if (!meta?.meetingId || !Number.isFinite(meta.t0WallMs)) return null
  const maxEndMs = folded.segments.reduce((max, segment) =>
    typeof segment.endMs === 'number' && Number.isFinite(segment.endMs) ? Math.max(max, segment.endMs) : max, 0)
  return { meetingId: meta.meetingId, window: { startMs: meta.t0WallMs, endMs: meta.t0WallMs + (maxEndMs || 60 * 60_000) } }
}

function matchingOrder(window: { startMs: number; endMs: number }, events: OverlappingCalendarEvent[]): OverlappingCalendarEvent[] {
  const remaining = [...events]
  const ordered: OverlappingCalendarEvent[] = []
  while (remaining.length > 0) {
    const next = pickMatchingEvent(window, remaining) as OverlappingCalendarEvent | null
    if (!next) break
    ordered.push(next)
    remaining.splice(remaining.indexOf(next), 1)
  }
  return ordered
}

/**
 * S78-3: このノートの予定として先に扱うもの。利用者が紐付けた予定(linkedEvent)が開始時の推定(candidateEventId)に勝つ。
 * どちらも関門(listMyMeetingEvents)を通った一覧の中からしか選ばないので、自分のカレンダーに無い保存済み ID は使われない。
 */
function preferredEvent(stamp: string, found: OverlappingCalendarEvent[], deps: MinutesConfirmDeps): OverlappingCalendarEvent | null | undefined {
  // 利用者が「紐付けない」を選んだノートには、開始時の推定も時間の一致も使わない
  if (deps.linkedNoneOf(stamp)) return null
  const linkedId = deps.linkedEventOf(stamp)?.eventId
  // 利用者が紐付けた予定が見つからない(消えた・別カレンダーへ移った)ときは推定で置き換えない
  if (linkedId) return found.find(candidate => candidate.eventId === linkedId) ?? null
  const candidateId = deps.candidateEventIdOf(stamp)
  return candidateId ? found.find(candidate => candidate.eventId === candidateId) : undefined
}

export async function listMinutesCalendarCandidates(stamp: string, deps: MinutesConfirmDeps): Promise<{
  window: { startMs: number; endMs: number }; candidates: OverlappingCalendarEvent[]; myCalendarsSet: boolean; myCalendarsStale: boolean
}> {
  // 未設定(null)も「どれも選んでいない」([])も、候補を出せない理由として確定シートに示す
  const ids = deps.settings.myCalendarIds
  const myCalendarsSet = (ids?.length ?? 0) > 0
  const none = { candidates: [], myCalendarsSet, myCalendarsStale: false }
  if (!validStamp(stamp)) return { window: { startMs: 0, endMs: 0 }, ...none }
  const session = meetingWindow(await deps.readSession(stamp))
  if (!session) return { window: { startMs: 0, endMs: 0 }, ...none }
  const ownId = deps.calendarEventOf(stamp)?.eventId
  const found = await listMyMeetingEvents(deps.run, session.window, deps.settings, ownId ? [ownId] : [])
  // 候補が無いとき、保存したカレンダーが消えていれば(アカウントの全同期で ID が変わる)その理由を示す
  // (一覧を読めないとき=許可なし・helper の失敗は、消えたとは言わない)
  const calendars = found.length === 0 && myCalendarsSet && deps.settings.calendarSync
    ? await listEventCalendars(deps.run).catch(() => [])
    : []
  const myCalendarsStale = calendars.length > 0 && myCalendarsStatus(ids, calendars) === 'stale'
  const preferred = preferredEvent(stamp, found, deps) ?? undefined
  const events = matchingOrder(session.window, preferred ? found.filter(event => event !== preferred) : found)
  if (preferred) events.unshift(preferred)
  return { window: session.window, candidates: events, myCalendarsSet: myCalendarsSet && !myCalendarsStale, myCalendarsStale }
}

export async function getMinutesRecord(stamp: string, deps: MinutesConfirmDeps): Promise<{
  confirmedAt: string | null; linkedEvent: LinkedEvent | null; linkedNone: boolean; calendarEvent: SavedCalendarEvent | null
}> {
  if (!validStamp(stamp)) return { confirmedAt: null, linkedEvent: null, linkedNone: false, calendarEvent: null }
  return {
    confirmedAt: deps.confirmedAtOf(stamp),
    linkedEvent: deps.linkedEventOf(stamp),
    linkedNone: deps.linkedNoneOf(stamp),
    calendarEvent: deps.calendarEventOf(stamp)
  }
}

const validStamp = (stamp: unknown): stamp is string =>
  typeof stamp === 'string' && /^meeting-\d{8}-\d{6}$/u.test(stamp)

function validRequest(request: MinutesConfirmRequest): boolean {
  if (!request || typeof request !== 'object' || !validStamp(request.stamp) || typeof request.title !== 'string' || request.title.length > 500) return false
  const choice = request.choice
  if (!choice || (choice.kind !== 'link' && choice.kind !== 'new' && choice.kind !== 'none')) return false
  return choice.kind !== 'link' || (
    typeof choice.eventId === 'string' && choice.eventId.trim().length > 0 && choice.eventId.length <= 4_096 &&
    typeof choice.title === 'string' && choice.title.trim().length > 0 && choice.title.length <= 500 &&
    typeof choice.calendar === 'string' && choice.calendar.length <= 500)
}

export async function confirmMinutes(request: MinutesConfirmRequest, deps: MinutesConfirmDeps): Promise<MinutesConfirmResult> {
  if (!validRequest(request)) return { ok: false, reason: 'invalid' }
  return runForNote(request.stamp, async () => {
    const sessionDir = deps.sessionDir(request.stamp)
    const files = await deps.readSession(request.stamp)
    const session = meetingWindow(files)
    if (!session) return { ok: false, reason: 'invalid' }
    const title = request.title.trim() || deps.historyDisplayTitle(request.stamp, deps.settings.uiLanguage)
    const linkedEvent: LinkedEvent | null = request.choice.kind === 'link'
      ? { eventId: request.choice.eventId, title: request.choice.title, calendar: request.choice.calendar }
      : null
    try {
      if (deps.settings.calendarSync) {
        const targetCalendarId = await ensureAppCalendar(deps.run, deps.settings)
        await deps.sync({
          stamp: request.stamp,
          meetingId: session.meetingId,
          openerPort: deps.openerPort,
          historyTitle: title,
          confirmed: true,
          ...session.window,
          minutes: files.minutesMd,
          minutesPath: join(sessionDir, 'minutes.md'),
          language: deps.settings.uiLanguage
        }, {
          run: deps.run,
          calendarEventOf: deps.calendarEventOf,
          setCalendarEvent: deps.setCalendarEvent,
          targetCalendarId
        })
      }
    } catch (error) {
      return { ok: false, reason: 'calendar_failed', message: (error as Error).message }
    }
    const confirmedAt = new Date().toISOString()
    deps.rename(request.stamp, title)
    deps.setLinkedEvent(request.stamp, request.choice.kind === 'none' ? 'none' : linkedEvent)
    deps.setConfirmedAt(request.stamp, confirmedAt)
    return { ok: true, confirmedAt, linkedEvent }
  })
}

export const defaultMinutesSync = syncMeetingNoteToCalendar

/**
 * S74-6(v2): 議事録生成時に、そのノートの時間帯の予定(題名・メモ欄・出席者)を読むだけで取り出す。
 * 利用者が紐付けた予定(見つからなければ予定を使わない) → 開始時の候補 → 時間の一致が最大の予定(S78-3)。
 * 読む前提と範囲は関門(S78-2)が持つ: 連携 ON・自分のカレンダーが決まっている・許可が fullAccess。連携 ON 前に録った会議も、
 * ON にした後なら読める。前提が欠ければ null(ダイアログは出さない)。
 */
export async function readNoteCalendarContext(stamp: string, deps: MinutesConfirmDeps): Promise<OverlappingCalendarEvent | null> {
  if (!validStamp(stamp)) return null
  const session = meetingWindow(await deps.readSession(stamp))
  if (!session) return null
  const ownId = deps.calendarEventOf(stamp)?.eventId
  const found = await listMyMeetingEvents(deps.run, session.window, deps.settings, ownId ? [ownId] : [])
  const preferred = preferredEvent(stamp, found, deps)
  return preferred !== undefined ? preferred : matchingOrder(session.window, found)[0] ?? null
}

/**
 * S73-8: 「詳細議事録」を押したら、そのノートの予定(暫定/確定)を詳細議事録の本文で upsert する。
 * 停止時の書き込み(S73-1)と同じ予定 ID を使い、既存の予定は変更しない。連携 OFF なら 'off' を返して画面で聞く。
 */
export async function syncNoteToCalendarNow(
  stamp: string,
  minutesOverride: string | null,
  deps: MinutesConfirmDeps
): Promise<'written' | 'off' | 'no_note'> {
  if (!validStamp(stamp)) return 'no_note'
  if (!deps.settings.calendarSync) return 'off'
  // S73-6(v3): 既定 ON のまま許可が未決なら、保存という利用者の操作に紐づけてここで求める
  const status = await deps.run('status')
  if (status.authorization === 'notDetermined') await deps.run('request-access')
  return runForNote(stamp, async () => {
    const files = await deps.readSession(stamp)
    const session = meetingWindow(files)
    if (!session) return 'no_note'
    const minutes = minutesOverride?.trim() ? minutesOverride : files.minutesMd
    const targetCalendarId = await ensureAppCalendar(deps.run, deps.settings)
    await deps.sync({
      stamp,
      meetingId: session.meetingId,
      openerPort: deps.openerPort,
      historyTitle: deps.historyDisplayTitle(stamp, deps.settings.uiLanguage),
      confirmed: deps.confirmedAtOf(stamp) !== null,
      ...session.window,
      minutes,
      minutesPath: join(deps.sessionDir(stamp), 'minutes.md'),
      language: deps.settings.uiLanguage
    }, { run: deps.run, calendarEventOf: deps.calendarEventOf, setCalendarEvent: deps.setCalendarEvent, targetCalendarId })
    return 'written'
  })
}

/**
 * S73-7: 連携を有効にする前の会議(設定 OFF・未導入のビルドで止めた会議)を遡って残す。
 * 候補は直近 {@link CALENDAR_BACKFILL_DAYS} 日の、議事録があり予定を持たないノート。
 * 書き込みは停止時と同じ upsert(確定済みなら確定版、それ以外は暫定版)で、既存の予定は変更しない。
 */
export const CALENDAR_BACKFILL_DAYS = 30

export interface CalendarBackfillCandidate { stamp: string; title: string; startMs: number }

export interface CalendarBackfillDeps extends MinutesConfirmDeps {
  listStamps(): string[]
  isDeleted(stamp: string): boolean
  activeStamp(): string | null
  nowMs(): number
}

async function backfillable(stamp: string, deps: CalendarBackfillDeps): Promise<{
  files: MinutesSessionFiles; session: NonNullable<ReturnType<typeof meetingWindow>>
} | null> {
  if (!validStamp(stamp) || deps.isDeleted(stamp) || stamp === deps.activeStamp() || deps.calendarEventOf(stamp)) return null
  const files = await deps.readSession(stamp)
  if (!files.minutesMd.trim()) return null
  const session = meetingWindow(files)
  if (!session || session.window.startMs < deps.nowMs() - CALENDAR_BACKFILL_DAYS * 86_400_000) return null
  return { files, session }
}

export async function listCalendarBackfill(deps: CalendarBackfillDeps): Promise<CalendarBackfillCandidate[]> {
  if (!deps.settings.calendarSync) return []
  const found: CalendarBackfillCandidate[] = []
  for (const stamp of deps.listStamps()) {
    const note = await backfillable(stamp, deps)
    if (note) found.push({ stamp, title: deps.historyDisplayTitle(stamp, deps.settings.uiLanguage), startMs: note.session.window.startMs })
  }
  return found.sort((a, b) => b.startMs - a.startMs)
}

export async function runCalendarBackfill(stamps: unknown, deps: CalendarBackfillDeps): Promise<{ written: number; failed: number; message?: string }> {
  if (!deps.settings.calendarSync || !Array.isArray(stamps)) return { written: 0, failed: 0 }
  const status = await deps.run('status')
  if (status.authorization !== 'fullAccess') return { written: 0, failed: 0, message: String(status.authorization ?? 'unknown') }
  let written = 0
  let failed = 0
  let message: string | undefined
  // 書き込み先は 1 回だけ解決する(deps.settings は呼出時点の写しなので、ループ内で呼ぶと専用カレンダーを重複作成する)
  let targetCalendarId: string | null = null
  for (const stamp of new Set(stamps.filter(validStamp))) {
    try {
      const done = await runForNote(stamp, async () => {
        // 列挙後に停止時の書き込み・削除が走っていても、ここで判定し直す(二重の予定を作らない)
        const note = await backfillable(stamp, deps)
        if (!note) return false
        targetCalendarId ??= await ensureAppCalendar(deps.run, deps.settings)
        await deps.sync({
          stamp,
          meetingId: note.session.meetingId,
          openerPort: deps.openerPort,
          historyTitle: deps.historyDisplayTitle(stamp, deps.settings.uiLanguage),
          confirmed: deps.confirmedAtOf(stamp) !== null,
          ...note.session.window,
          minutes: note.files.minutesMd,
          minutesPath: join(deps.sessionDir(stamp), 'minutes.md'),
          language: deps.settings.uiLanguage
        }, { run: deps.run, calendarEventOf: deps.calendarEventOf, setCalendarEvent: deps.setCalendarEvent, targetCalendarId })
        return true
      })
      if (done) written += 1
    } catch (error) {
      failed += 1
      message = (error as Error).message
    }
  }
  return { written, failed, ...(message ? { message } : {}) }
}
