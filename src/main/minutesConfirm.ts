import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickMatchingEvent } from '@shared/calendarEntry'
import type { HistoryCandidateEvent } from '@shared/history'
import { foldMeetingSession } from '@shared/meetingLog'
import {
  transition,
  type LinkedEvent,
  type MinutesConfirmRequest,
  type MinutesConfirmResult,
  type NoteRecord
} from '@shared/minutesRecord'
import type { UiLanguage } from '@shared/types'
import {
  listOverlappingEvents,
  syncMeetingNoteToCalendar,
  type CalendarHelperRunner,
  type MeetingCalendarSyncInput,
  type MeetingCalendarSyncResult,
  type OverlappingCalendarEvent
} from './calendarSync'
import type { MinutesFile } from './minutesStore'

export interface MinutesSessionFiles {
  meetingJson: string | null
  segmentsJsonl: string
  minutesMd: string
}

export interface MinutesConfirmDeps {
  readMinutes(sessionDir: string): Promise<MinutesFile | null>
  writeMinutes(sessionDir: string, value: MinutesFile): Promise<void>
  sessionDir(stamp: string): string
  readSession(stamp: string): Promise<MinutesSessionFiles>
  run: CalendarHelperRunner
  sync(input: MeetingCalendarSyncInput, deps: {
    run: CalendarHelperRunner
    eventIdOf(stamp: string): string | null
    setEventId(stamp: string, eventId: string): void
  }): Promise<MeetingCalendarSyncResult>
  settings: { calendarSync: boolean; calendarTargetId: string | null; uiLanguage: UiLanguage }
  calendarEventOf(stamp: string): string | null
  setCalendarEvent(stamp: string, eventId: string): void
  candidateEventOf(stamp: string): HistoryCandidateEvent | null
  setLinkedEvent(stamp: string, linkedEvent: LinkedEvent | null): void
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

function meetingWindow(files: MinutesSessionFiles): {
  meetingId: string
  window: { startMs: number; endMs: number }
} | null {
  const folded = foldMeetingSession(files.segmentsJsonl, files.meetingJson)
  const meta = folded.meetingMeta
  if (!meta || !meta.meetingId || !Number.isFinite(meta.t0WallMs)) return null
  const maxEndMs = folded.segments.reduce((max, segment) => {
    const endMs = segment.endMs
    return typeof endMs === 'number' && Number.isFinite(endMs) ? Math.max(max, endMs) : max
  }, 0)
  return {
    meetingId: meta.meetingId,
    window: { startMs: meta.t0WallMs, endMs: meta.t0WallMs + (maxEndMs > 0 ? maxEndMs : 60 * 60_000) }
  }
}

function matchingOrder(
  window: { startMs: number; endMs: number },
  events: OverlappingCalendarEvent[]
): OverlappingCalendarEvent[] {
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
  window: { startMs: number; endMs: number }
  candidates: OverlappingCalendarEvent[]
}> {
  if (!validStamp(stamp)) return { window: { startMs: 0, endMs: 0 }, candidates: [] }
  const session = meetingWindow(await deps.readSession(stamp))
  if (!session) return { window: { startMs: 0, endMs: 0 }, candidates: [] }
  const found = await listOverlappingEvents(deps.run, session.window)
  const preferredId = deps.candidateEventOf(stamp)?.eventId
  const preferred = preferredId ? found.find(event => event.eventId === preferredId) : undefined
  const events = matchingOrder(session.window, preferred ? found.filter(event => event !== preferred) : found)
  if (preferred) events.unshift(preferred)
  return { window: session.window, candidates: events }
}

export async function getMinutesRecord(stamp: string, deps: MinutesConfirmDeps): Promise<{
  record: NoteRecord | null
  candidateEvent: HistoryCandidateEvent | null
  linkedEvent: LinkedEvent | null
  calendarEventId: string | null
}> {
  if (!validStamp(stamp)) return { record: null, candidateEvent: null, linkedEvent: null, calendarEventId: null }
  const file = await deps.readMinutes(deps.sessionDir(stamp))
  return {
    record: file?.record ?? null,
    candidateEvent: deps.candidateEventOf(stamp),
    linkedEvent: file?.record.linkedEvent ?? null,
    calendarEventId: deps.calendarEventOf(stamp)
  }
}

const validStamp = (stamp: unknown): stamp is string =>
  typeof stamp === 'string' && /^meeting-\d{8}-\d{6}$/u.test(stamp)

function validRequest(request: MinutesConfirmRequest): boolean {
  if (!request || typeof request !== 'object' || !validStamp(request.stamp) || typeof request.title !== 'string' || request.title.length > 500) return false
  if (request.calendarId !== null && (typeof request.calendarId !== 'string' || request.calendarId.length > 4_096)) return false
  const choice = request.choice
  if (!choice || (choice.kind !== 'link' && choice.kind !== 'new' && choice.kind !== 'none')) return false
  return choice.kind !== 'link' || (
    choice.eventId.trim().length > 0 && choice.eventId.length <= 4_096 &&
    choice.title.trim().length > 0 && choice.title.length <= 500 &&
    choice.calendar.length <= 500
  )
}

function startConfirmation(record: NoteRecord): NoteRecord | null {
  let next = record
  if (next.state === 'generated') next = transition(next, { type: 'edit' })
  if (next.state === 'confirmed' || next.state === 'linked') next = transition(next, { type: 'reopen' })
  if (next.state !== 'editing') return null
  return transition(next, { type: 'confirm_start' })
}

export async function confirmMinutes(
  request: MinutesConfirmRequest,
  deps: MinutesConfirmDeps
): Promise<MinutesConfirmResult> {
  if (!request || typeof request !== 'object') return { ok: false, reason: 'invalid' }
  if (!request.entitled) return { ok: false, reason: 'not_entitled' }
  if (!validRequest(request)) return { ok: false, reason: 'invalid' }
  const sessionDir = deps.sessionDir(request.stamp)
  const file = await deps.readMinutes(sessionDir)
  if (!file) return { ok: false, reason: 'no_minutes' }
  const confirming = startConfirmation(file.record)
  if (!confirming) return { ok: false, reason: 'invalid' }
  const files = await deps.readSession(request.stamp)
  const session = meetingWindow(files)
  if (!session) return { ok: false, reason: 'invalid' }
  const linkedEvent: LinkedEvent | null = request.choice.kind === 'link'
    ? { eventId: request.choice.eventId, title: request.choice.title, calendar: request.choice.calendar }
    : null

  try {
    if (deps.settings.calendarSync) {
      await deps.sync({
        stamp: request.stamp,
        meetingId: session.meetingId,
        openerPort: deps.openerPort,
        historyTitle: request.title.trim() || deps.historyDisplayTitle(request.stamp, deps.settings.uiLanguage),
        linkedTitle: request.choice.kind === 'link' ? request.choice.title : null,
        state: 'confirmed',
        ...session.window,
        minutes: files.minutesMd,
        minutesPath: join(sessionDir, 'minutes.md'),
        language: deps.settings.uiLanguage,
        calendarId: deps.settings.calendarTargetId
      }, {
        run: deps.run,
        eventIdOf: deps.calendarEventOf,
        setEventId: deps.setCalendarEvent
      })
    }
  } catch {
    const failed = transition(confirming, { type: 'confirm_failed' })
    await deps.writeMinutes(sessionDir, { ...file, record: failed })
    return { ok: false, reason: 'calendar_failed' }
  }

  const record = transition(confirming, { type: 'confirm_done', linkedEvent })
  await deps.writeMinutes(sessionDir, { ...file, record })
  deps.setLinkedEvent(request.stamp, linkedEvent)
  return { ok: true, record }
}

export const defaultMinutesSync = syncMeetingNoteToCalendar
