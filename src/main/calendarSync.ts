import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { UiLanguage } from '@shared/types'
import {
  CALENDAR_TITLE,
  buildCalendarEntry,
  type OverlappingCalendarEvent
} from '@shared/calendarEntry'
import { config } from './config'
import { swiftHelperNeedsBuild } from './swiftHelper'

/**
 * S73: 会議ノートを macOS カレンダー(EventKit)の「自動通訳くん」カレンダーへ予定として残す。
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
            if (err) reject(new CalendarHelperError('spawn', err.message))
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

export interface MeetingCalendarSyncInput {
  stamp: string
  historyTitle: string
  startMs: number
  endMs: number
  minutes: string
  minutesPath: string | null
  language: UiLanguage
}

export interface MeetingCalendarSyncDeps {
  run: CalendarHelperRunner
  /** history-meta に保存済みの予定 ID(無ければ null) */
  eventIdOf(stamp: string): string | null
  /** 予定 ID を history-meta へ保存する */
  setEventId(stamp: string, eventId: string): void
}

export interface MeetingCalendarSyncResult {
  eventId: string
  created: boolean
  title: string
}

function parseOverlapping(value: unknown): OverlappingCalendarEvent[] {
  if (!Array.isArray(value)) return []
  const events: OverlappingCalendarEvent[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    if (typeof record.title !== 'string' || typeof record.startMs !== 'number' || typeof record.endMs !== 'number') continue
    events.push({
      title: record.title,
      startMs: record.startMs,
      endMs: record.endMs,
      calendar: typeof record.calendar === 'string' ? record.calendar : '',
      allDay: record.allDay === true
    })
  }
  return events
}

/**
 * ノート 1 件をアプリ所有カレンダーの予定 1 件へ upsert する。
 * 同じ stamp の再停止(S72-3)は保存済み ID で同じ予定を更新し、予定が消されていれば作り直す。
 */
export async function syncMeetingNoteToCalendar(
  input: MeetingCalendarSyncInput,
  deps: MeetingCalendarSyncDeps
): Promise<MeetingCalendarSyncResult> {
  const window = { startMs: input.startMs, endMs: Math.max(input.endMs, input.startMs + 1) }
  let overlapping: OverlappingCalendarEvent[] = []
  try {
    const found = await deps.run('overlapping', { ...window, excludeCalendarTitle: CALENDAR_TITLE })
    overlapping = parseOverlapping(found.events)
  } catch (error) {
    // 題名の借用は任意。読み取りだけの失敗で書き込みを諦めない(access_denied は upsert 側で再び出る)
    if (error instanceof CalendarHelperError && error.code === 'access_denied') throw error
  }
  const entry = buildCalendarEntry({ ...input, overlapping })
  const saved = await deps.run('upsert', {
    eventId: deps.eventIdOf(input.stamp),
    calendarTitle: CALENDAR_TITLE,
    ...entry
  })
  const eventId = typeof saved.eventId === 'string' ? saved.eventId : ''
  if (!eventId) throw new CalendarHelperError('protocol', 'calendar-apple returned no eventId')
  deps.setEventId(input.stamp, eventId)
  return { eventId, created: saved.created === true, title: entry.title }
}

/** 会議の削除(S35-1 フォルダ削除)に合わせてアプリ所有カレンダーの予定も片付ける。無ければ false */
export async function deleteMeetingCalendarEvent(run: CalendarHelperRunner, eventId: string): Promise<boolean> {
  const result = await run('delete', { eventId, calendarTitle: CALENDAR_TITLE })
  return result.deleted === true
}
