import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { confirmMinutes, type MinutesConfirmDeps } from '../src/main/minutesConfirm'
import { readMinutes, writeMinutes, type MinutesFile } from '../src/main/minutesStore'
import { syncMeetingNoteToCalendar, type CalendarHelperRunner } from '../src/main/calendarSync'

const stamp = 'meeting-20260921-100000'
const request = { stamp, entitled: true, title: '利用者の確定題名', choice: { kind: 'new' as const }, calendarId: 'A' }
const initial = (): MinutesFile => ({ formatVersion: 1, record: { state: 'generated', revision: 1, inputHash: 'h' }, structured: null, generatedAt: '2026-09-21' })
function harness() {
  let file = initial()
  let eventId: string | null = null
  const calls: Array<Record<string, unknown>> = []
  const pending: Array<() => void> = []
  const run: CalendarHelperRunner = async (_cmd, input) => {
    calls.push(input as Record<string, unknown>)
    const id = `event-${calls.length}`
    await new Promise<void>(resolve => pending.push(resolve))
    return { eventId: id, created: true }
  }
  const deps: MinutesConfirmDeps = {
    readMinutes: async () => structuredClone(file),
    writeMinutes: async (_dir, next) => { file = next },
    sessionDir: () => '/sessions/' + stamp,
    readSession: async () => ({ meetingJson: JSON.stringify({ formatVersion: 1, meetingId: '123e4567-e89b-12d3-a456-426614174000', stamp, t0WallMs: 1_000_000 }), segmentsJsonl: '', minutesMd: '# 本文' }),
    run, sync: syncMeetingNoteToCalendar,
    settings: { calendarSync: true, calendarTargetId: 'A', uiLanguage: 'ja' },
    calendarEventOf: () => eventId, setCalendarEvent: (_stamp, id) => { eventId = id },
    candidateEventOf: () => null, setLinkedEvent: vi.fn(), historyDisplayTitle: () => '元題名', openerPort: 47831
  }
  return { deps, calls, pending, file: () => file, eventId: () => eventId }
}
async function flush() { for (let n = 0; n < 20; n++) await Promise.resolve() }

// These assertions record the current defects, not the desired acceptance behavior.
describe('T146 audit: observed counterexamples at main/storage boundaries', () => {
  it('parallel confirmations both create with null ID; only last ID survives', async () => {
    const h = harness()
    const a = confirmMinutes(request, h.deps), b = confirmMinutes(request, h.deps)
    await flush()
    expect(h.calls.map(call => call.eventId)).toEqual([null, null])
    expect(h.file().record.state).toBe('generated') // confirming was never persisted
    h.pending.forEach(resolve => resolve())
    expect((await Promise.all([a, b])).every(result => result.ok)).toBe(true)
    expect(h.eventId()).toBe('event-2')
  })
  it('calendar success followed by disk failure rejects without editing recovery', async () => {
    const h = harness()
    h.deps.writeMinutes = async () => { throw new Error('ENOSPC') }
    const result = confirmMinutes(request, h.deps)
    const rejected = expect(result).rejects.toThrow('ENOSPC')
    await flush(); h.pending[0]()
    await rejected
    expect(h.eventId()).toBe('event-1')
    expect(h.file().record.state).toBe('generated')
  })
  it('calendarSync OFF discards the user title even on successful confirmation', async () => {
    const h = harness(); h.deps.settings.calendarSync = false
    expect((await confirmMinutes(request, h.deps)).ok).toBe(true)
    expect(JSON.stringify(h.file())).not.toContain(request.title)
    expect(h.calls).toHaveLength(0)
  })
  it('request destination A is ignored when current settings say B', async () => {
    const h = harness(); h.deps.settings.calendarTargetId = 'B'
    const result = confirmMinutes(request, h.deps)
    await flush(); expect(h.calls[0].calendarId).toBe('B')
    h.pending[0](); await result
  })
  it('malformed link IPC throws instead of returning invalid', async () => {
    const h = harness()
    await expect(confirmMinutes({ ...request, choice: { kind: 'link' } } as never, h.deps)).rejects.toThrow(TypeError)
    expect(h.calls).toHaveLength(0)
  })
  it('persisted confirming is a permanent rejection, with no recovery write', async () => {
    const h = harness(); h.file().record.state = 'confirming'
    expect(await confirmMinutes(request, h.deps)).toEqual({ ok: false, reason: 'invalid' })
    expect(h.file().record.state).toBe('confirming')
  })
  it('old confirmation overwrites a newer generated revision after await', async () => {
    const h = harness()
    const result = confirmMinutes(request, h.deps)
    await flush()
    await h.deps.writeMinutes('', { ...initial(), record: { state: 'generated', revision: 2, inputHash: 'new' } })
    h.pending[0](); await result
    expect(h.file().record).toMatchObject({ state: 'confirmed', revision: 1, inputHash: 'h' })
  })
  it('same-millisecond writes share temp name; one rename fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 't146-write-'))
    const date = vi.spyOn(Date, 'now').mockReturnValue(12345)
    try {
      const results = await Promise.allSettled([writeMinutes(dir, initial()), writeMinutes(dir, initial())])
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1)
    } finally { date.mockRestore(); await rm(dir, { recursive: true, force: true }) }
  })
  it('broken minutes JSON shrinks to null; absent meeting metadata has no effect', async () => {
    const dir = await mkdtemp(join(tmpdir(), 't146-corrupt-'))
    try {
      await writeFile(join(dir, 'minutes.json'), '{broken')
      expect(await readMinutes(dir)).toBeNull()
    } finally { await rm(dir, { recursive: true, force: true }) }
    const h = harness()
    h.deps.readSession = async () => ({ meetingJson: null, segmentsJsonl: '', minutesMd: '' })
    expect(await confirmMinutes(request, h.deps)).toEqual({ ok: false, reason: 'invalid' })
    expect(h.calls).toHaveLength(0)
  })
})
