import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { confirmMinutes, type MinutesConfirmDeps } from '../src/main/minutesConfirm'
import { readMinutes, writeMinutes, type MinutesFile } from '../src/main/minutesStore'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const stamp = 'meeting-20260921-100000'
const request = { stamp, title: '利用者の確定題名', choice: { kind: 'new' as const } }

function harness() {
  let event: { eventId: string; calendarId: string | null } | null = null
  const calls: Array<Record<string, unknown>> = []
  const renamed: string[] = []
  const deps: MinutesConfirmDeps = {
    sessionDir: () => '/sessions/' + stamp,
    readSession: async () => ({ meetingJson: JSON.stringify({ formatVersion: 1, meetingId: '123e4567-e89b-12d3-a456-426614174000', stamp, t0WallMs: 1_000_000 }), segmentsJsonl: '', minutesMd: '# 本文' }),
    run: async () => ({}),
    sync: async (input, syncDeps) => {
      calls.push({ eventId: syncDeps.calendarEventOf(stamp)?.eventId ?? null, ...input })
      const saved = { eventId: event?.eventId ?? 'event-1', calendarId: syncDeps.targetCalendarId }
      syncDeps.setCalendarEvent(stamp, saved)
      return { eventId: saved.eventId, created: event === null, title: '📝 会議' }
    },
    settings: { ...DEFAULT_SETTINGS, calendarSync: true, calendarTargetId: 'A', uiLanguage: 'ja' },
    calendarEventOf: () => event,
    setCalendarEvent: (_stamp, value) => { event = value },
    candidateEventIdOf: () => null,
    linkedEventOf: () => null,
    linkedNoneOf: () => false,
    confirmedAtOf: () => null,
    setLinkedEvent: vi.fn(),
    setConfirmedAt: vi.fn(),
    rename: (_stamp, title) => { renamed.push(title) },
    historyDisplayTitle: () => '元題名',
    openerPort: 47831
  }
  return { deps, calls, renamed, event: () => event }
}

describe('S74-3(v2) T146 audit: safe main/storage boundaries', () => {
  it('並行確定を stamp 単位で直列化し、予定は1件に保つ', async () => {
    const h = harness()
    expect((await Promise.all([confirmMinutes(request, h.deps), confirmMinutes(request, h.deps)])).every(result => result.ok)).toBe(true)
    expect(h.calls.map(call => call.eventId)).toEqual([null, 'event-1'])
    expect(h.event()).toEqual({ eventId: 'event-1', calendarId: 'A' })
  })

  it('同期 OFF でも利用者題名を保存する', async () => {
    const h = harness(); h.deps.settings.calendarSync = false
    expect((await confirmMinutes(request, h.deps)).ok).toBe(true)
    expect(h.renamed).toEqual([request.title])
    expect(h.calls).toHaveLength(0)
  })

  it('不正 link IPC は throw せず invalid を返す', async () => {
    const h = harness()
    await expect(confirmMinutes({ ...request, choice: { kind: 'link' } } as never, h.deps))
      .resolves.toEqual({ ok: false, reason: 'invalid' })
  })

  it('同一 ms の書き込みも UUID tmp で衝突しない', async () => {
    const dir = await mkdtemp(join(tmpdir(), 't146-write-'))
    const date = vi.spyOn(Date, 'now').mockReturnValue(12345)
    const value: MinutesFile = { formatVersion: 2, structured: null, generatedAt: '2026-09-21' }
    try {
      await expect(Promise.all([writeMinutes(dir, value), writeMinutes(dir, value)])).resolves.toHaveLength(2)
      expect(await readMinutes(dir)).toEqual(value)
    } finally { date.mockRestore(); await rm(dir, { recursive: true, force: true }) }
  })
})
