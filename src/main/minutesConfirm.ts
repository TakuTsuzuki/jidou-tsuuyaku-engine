import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickMatchingEvent } from '@shared/calendarEntry'
import { foldMeetingSession } from '@shared/meetingLog'
import type { LinkedEvent, MinutesConfirmRequest, MinutesConfirmResult } from '@shared/minutesRecord'
import type { UiLanguage, UserSettings } from '@shared/types'
import {
  ensureAppCalendar,
  listOverlappingEvents,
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
  confirmedAtOf(stamp: string): string | null
  setLinkedEvent(stamp: string, linkedEvent: LinkedEvent | null): void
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

export async function listMinutesCalendarCandidates(stamp: string, deps: MinutesConfirmDeps): Promise<{
  window: { startMs: number; endMs: number }; candidates: OverlappingCalendarEvent[]
}> {
  if (!validStamp(stamp)) return { window: { startMs: 0, endMs: 0 }, candidates: [] }
  const session = meetingWindow(await deps.readSession(stamp))
  if (!session) return { window: { startMs: 0, endMs: 0 }, candidates: [] }
  if (!deps.settings.calendarSync) return { window: session.window, candidates: [] }
  const status = await deps.run('status')
  if (status.authorization !== 'fullAccess') return { window: session.window, candidates: [] }
  const ownId = deps.calendarEventOf(stamp)?.eventId
  const found = await listOverlappingEvents(deps.run, session.window, ownId ? [ownId] : [])
  const preferredId = deps.candidateEventIdOf(stamp)
  const preferred = preferredId ? found.find(event => event.eventId === preferredId) : undefined
  const events = matchingOrder(session.window, preferred ? found.filter(event => event !== preferred) : found)
  if (preferred) events.unshift(preferred)
  return { window: session.window, candidates: events }
}

export async function getMinutesRecord(stamp: string, deps: MinutesConfirmDeps): Promise<{
  confirmedAt: string | null; linkedEvent: LinkedEvent | null; calendarEvent: SavedCalendarEvent | null
}> {
  if (!validStamp(stamp)) return { confirmedAt: null, linkedEvent: null, calendarEvent: null }
  return {
    confirmedAt: deps.confirmedAtOf(stamp),
    linkedEvent: deps.linkedEventOf(stamp),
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
    deps.setLinkedEvent(request.stamp, linkedEvent)
    deps.setConfirmedAt(request.stamp, confirmedAt)
    return { ok: true, confirmedAt, linkedEvent }
  })
}

export const defaultMinutesSync = syncMeetingNoteToCalendar
