import { describe, expect, it, vi } from 'vitest'
import { confirmMinutes, getMinutesRecord, listMinutesCalendarCandidates, type MinutesConfirmDeps } from '../src/main/minutesConfirm'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const STAMP = 'meeting-20260921-100000'
const T0 = Date.UTC(2026, 8, 21, 1)

function deps(overrides: Partial<MinutesConfirmDeps> = {}): MinutesConfirmDeps & { synced: Array<Record<string, unknown>> } {
  const synced: Array<Record<string, unknown>> = []
  return {
    sessionDir: () => '/sessions/' + STAMP,
    readSession: async () => ({
      meetingJson: JSON.stringify({ formatVersion: 1, meetingId: '123e4567-e89b-12d3-a456-426614174000', stamp: STAMP, t0WallMs: T0 }),
      segmentsJsonl: JSON.stringify({ v: 1, seq: 1, at: 0, kind: 'upsert', segment: { id: 'zh-1', speaker: 'S1', text: '下周发布', startMs: 0, endMs: 25 * 60_000, isFinal: true, language: 'zh-Hans', translations: {} } }),
      minutesMd: '## 决定\n- 下周发布'
    }),
    run: async (command) => command === 'status' ? { authorization: 'fullAccess' } : { events: [] },
    sync: async (input) => { synced.push(input as unknown as Record<string, unknown>); return { eventId: 'owned-1', created: false, title: '📝 周会' } },
    settings: { ...DEFAULT_SETTINGS, calendarSync: true, calendarTargetId: 'cal-work', uiLanguage: 'zh-Hans' },
    calendarEventOf: () => ({ eventId: 'owned-1', calendarId: 'cal-work' }),
    setCalendarEvent: vi.fn(),
    candidateEventIdOf: () => null,
    linkedEventOf: () => null,
    confirmedAtOf: () => null,
    setLinkedEvent: vi.fn(),
    setConfirmedAt: vi.fn(),
    rename: vi.fn(),
    historyDisplayTitle: () => '履历题名',
    openerPort: 47_831,
    synced,
    ...overrides
  }
}

describe('S74-3(v2) 議事録の確定', () => {
  it.each([
    ['link', { kind: 'link', eventId: 'source-1', title: '周会', calendar: '工作' } as const],
    ['new', { kind: 'new' } as const],
    ['none', { kind: 'none' } as const]
  ])('%s 経路は同じ confirmed upsert を使う', async (_name, choice) => {
    const d = deps()
    const result = await confirmMinutes({ stamp: STAMP, title: '利用者题名', choice }, d)
    expect(result.ok).toBe(true)
    expect(d.synced).toHaveLength(1)
    expect(d.synced[0]).toMatchObject({ confirmed: true, historyTitle: '利用者题名', language: 'zh-Hans' })
    expect(d.rename).toHaveBeenCalledWith(STAMP, '利用者题名')
    expect(d.setLinkedEvent).toHaveBeenCalledWith(STAMP, choice.kind === 'link'
      ? { eventId: 'source-1', title: '周会', calendar: '工作' }
      : null)
    expect(d.setConfirmedAt).toHaveBeenCalledOnce()
  })

  it('minutes.json が無くても minutes.md で確定できる', async () => {
    await expect(confirmMinutes({ stamp: STAMP, title: '', choice: { kind: 'new' } }, deps()))
      .resolves.toMatchObject({ ok: true })
  })

  it('calendar_failed は題名・紐付け・確定時刻を変更しない', async () => {
    const d = deps({ sync: async () => { throw new Error('denied') } })
    await expect(confirmMinutes({ stamp: STAMP, title: '顧客会議', choice: { kind: 'new' } }, d))
      .resolves.toMatchObject({ ok: false, reason: 'calendar_failed' })
    expect(d.rename).not.toHaveBeenCalled()
    expect(d.setLinkedEvent).not.toHaveBeenCalled()
    expect(d.setConfirmedAt).not.toHaveBeenCalled()
  })

  it('calendarSync OFF は helper を呼ばず確定事実だけ保存する', async () => {
    const run = vi.fn()
    const d = deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: false, uiLanguage: 'ja' }, run })
    await expect(confirmMinutes({ stamp: STAMP, title: '', choice: { kind: 'none' } }, d)).resolves.toMatchObject({ ok: true })
    expect(run).not.toHaveBeenCalled()
    expect(d.setConfirmedAt).toHaveBeenCalledOnce()
  })

  it('OFF と未許可は候補を読まない', async () => {
    const offRun = vi.fn()
    await expect(listMinutesCalendarCandidates(STAMP, deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: false, uiLanguage: 'ja' }, run: offRun })))
      .resolves.toMatchObject({ candidates: [] })
    expect(offRun).not.toHaveBeenCalled()
    const deniedRun = vi.fn(async () => ({ authorization: 'notDetermined' }))
    await expect(listMinutesCalendarCandidates(STAMP, deps({ run: deniedRun }))).resolves.toMatchObject({ candidates: [] })
    expect(deniedRun).toHaveBeenCalledTimes(1)
  })

  it('自分の公開予定を候補から除外し、開始候補を先頭にする', async () => {
    const calls: unknown[] = []
    const d = deps({
      candidateEventIdOf: () => 'start',
      run: async (command, input) => {
        calls.push([command, input])
        return command === 'status' ? { authorization: 'fullAccess' } : { events: [
          { eventId: 'start', title: '开始候选', calendar: 'Work', startMs: T0, endMs: T0 + 30 * 60_000 },
          { eventId: 'best', title: '大会', calendar: 'Work', startMs: T0, endMs: T0 + 25 * 60_000 }
        ] }
      }
    })
    const result = await listMinutesCalendarCandidates(STAMP, d)
    expect(result.candidates.map(event => event.eventId)).toEqual(['start', 'best'])
    expect(calls[1]).toEqual(['overlapping', expect.objectContaining({ excludeEventIds: ['owned-1'] })])
  })

  it('record-get は history-meta の3事実だけを返す', async () => {
    const linkedEvent = { eventId: 'source', title: '周会', calendar: 'Work' }
    await expect(getMinutesRecord(STAMP, deps({ linkedEventOf: () => linkedEvent, confirmedAtOf: () => 'now' })))
      .resolves.toEqual({ confirmedAt: 'now', linkedEvent, calendarEvent: { eventId: 'owned-1', calendarId: 'cal-work' } })
  })
})
