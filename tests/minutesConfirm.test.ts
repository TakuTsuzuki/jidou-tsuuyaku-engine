import { describe, expect, it, vi } from 'vitest'
import { confirmMinutes, listMinutesCalendarCandidates, type MinutesConfirmDeps } from '../src/main/minutesConfirm'
import type { MinutesFile } from '../src/main/minutesStore'
import { EMPTY_HISTORY_META, metaSetLinkedEvent } from '../src/shared/history'

const STAMP = 'meeting-20260921-100000'
const T0 = Date.UTC(2026, 8, 21, 1)
const file = (state: MinutesFile['record']['state'] = 'generated'): MinutesFile => ({
  formatVersion: 1,
  record: { state, revision: 1, inputHash: 'hash' },
  structured: null,
  generatedAt: '2026-09-21T01:30:00.000Z'
})

function deps(overrides: Partial<MinutesConfirmDeps> = {}): MinutesConfirmDeps & {
  writes: MinutesFile[]
  synced: Array<Record<string, unknown>>
} {
  const writes: MinutesFile[] = []
  const synced: Array<Record<string, unknown>> = []
  return {
    readMinutes: async () => file(),
    writeMinutes: async (_dir, value) => { writes.push(value) },
    sessionDir: () => '/sessions/' + STAMP,
    readSession: async () => ({
      meetingJson: JSON.stringify({ formatVersion: 1, meetingId: '123e4567-e89b-12d3-a456-426614174000', stamp: STAMP, t0WallMs: T0 }),
      segmentsJsonl: [
        JSON.stringify({ v: 1, seq: 1, at: 0, kind: 'upsert', segment: { id: 'zh-1', speaker: 'S1', text: '下周发布', startMs: 0, endMs: 25 * 60_000, isFinal: true, language: 'zh-Hans', translations: {} } })
      ].join('\n'),
      minutesMd: '## 决定\n- 下周发布'
    }),
    run: async () => ({ events: [] }),
    sync: async (input) => { synced.push(input as unknown as Record<string, unknown>); return { eventId: 'owned-1', created: false, title: '📝 周会' } },
    settings: { calendarSync: true, calendarTargetId: 'cal-work', uiLanguage: 'zh-Hans' },
    calendarEventOf: () => 'owned-1',
    setCalendarEvent: vi.fn(),
    candidateEventOf: () => null,
    setLinkedEvent: vi.fn(),
    historyDisplayTitle: () => '履歴题名',
    openerPort: 47_831,
    writes,
    synced,
    ...overrides
  }
}

describe('S74-3 議事録の確定', () => {
  it.each([
    ['link', 'generated', { kind: 'link', eventId: 'source-1', title: '周会', calendar: '工作' } as const, 'linked'],
    ['new', 'editing', { kind: 'new' } as const, 'confirmed'],
    ['none', 'linked', { kind: 'none' } as const, 'confirmed']
  ] as const)('%s 経路を確定して暂定予定を更新する', async (_name, initialState, choice, state) => {
    const d = deps({ readMinutes: async () => file(initialState) })
    const result = await confirmMinutes({ stamp: STAMP, entitled: true, title: '', choice, calendarId: 'cal-work' }, d)
    expect(result.ok && result.record.state).toBe(state)
    expect(d.synced).toHaveLength(1)
    expect(d.synced[0]).toMatchObject({
      state: 'confirmed', historyTitle: '履歴题名', linkedTitle: choice.kind === 'link' ? '周会' : null,
      startMs: T0, endMs: T0 + 25 * 60_000, calendarId: 'cal-work', language: 'zh-Hans'
    })
    expect(d.writes.at(-1)?.record.state).toBe(state)
    expect(d.setLinkedEvent).toHaveBeenCalledWith(STAMP, choice.kind === 'link'
      ? { eventId: 'source-1', title: '周会', calendar: '工作' }
      : null)
  })

  it('not_entitled と no_minutes は外部効果なしで拒否する', async () => {
    const unpaid = deps()
    await expect(confirmMinutes({ stamp: STAMP, entitled: false, title: '', choice: { kind: 'new' }, calendarId: null }, unpaid))
      .resolves.toEqual({ ok: false, reason: 'not_entitled' })
    expect(unpaid.synced).toHaveLength(0)

    const missing = deps({ readMinutes: async () => null })
    await expect(confirmMinutes({ stamp: STAMP, entitled: true, title: '', choice: { kind: 'new' }, calendarId: null }, missing))
      .resolves.toEqual({ ok: false, reason: 'no_minutes' })
  })

  it('calendar_failed は confirming を残さず editing を保存する', async () => {
    const d = deps({ sync: async () => { throw new Error('private helper detail') } })
    await expect(confirmMinutes({ stamp: STAMP, entitled: true, title: '顧客会議', choice: { kind: 'new' }, calendarId: 'cal-work' }, d))
      .resolves.toEqual({ ok: false, reason: 'calendar_failed' })
    expect(d.writes.at(-1)?.record.state).toBe('editing')
  })

  it('calendarSync OFF は helper を呼ばず確定状態だけ保存する', async () => {
    const d = deps({ settings: { calendarSync: false, calendarTargetId: null, uiLanguage: 'ja' } })
    const result = await confirmMinutes({ stamp: STAMP, entitled: true, title: '', choice: { kind: 'none' }, calendarId: null }, d)
    expect(result.ok && result.record.state).toBe('confirmed')
    expect(d.synced).toHaveLength(0)
  })

  it('最終 segment が無ければ開始から60分を候補窓にする', async () => {
    const d = deps({
      readSession: async () => ({
        meetingJson: JSON.stringify({ formatVersion: 1, meetingId: '123e4567-e89b-12d3-a456-426614174000', stamp: STAMP, t0WallMs: T0 }),
        segmentsJsonl: '', minutesMd: ''
      }),
      run: async () => ({ events: [] })
    })
    await expect(listMinutesCalendarCandidates(STAMP, d)).resolves.toMatchObject({
      window: { startMs: T0, endMs: T0 + 60 * 60_000 }
    })
  })

  it('開始時の候補を先頭にし、残りを重なり順にする', async () => {
    const d = deps({
      candidateEventOf: () => ({ eventId: 'start', title: '開始候補', calendar: 'Work', attendees: [] }),
      run: async () => ({ events: [
        { eventId: 'best', title: '重なり大', calendar: 'Work', startMs: T0, endMs: T0 + 25 * 60_000 },
        { eventId: 'start', title: '開始候補', calendar: 'Work', startMs: T0 + 24 * 60_000, endMs: T0 + 26 * 60_000 }
      ] })
    })
    const result = await listMinutesCalendarCandidates(STAMP, d)
    expect(result.candidates.map(candidate => candidate.eventId)).toEqual(['start', 'best'])
  })

  it('history-meta の他フィールドを保って linkedEvent だけ更新する', () => {
    const meta = { ...EMPTY_HISTORY_META, sessions: { [STAMP]: { title: '手動名', calendarEventId: 'owned-1' } } }
    const next = metaSetLinkedEvent(meta, STAMP, { eventId: 'source-1', title: '周会', calendar: 'Work' })
    expect(next.sessions[STAMP]).toEqual({
      title: '手動名', calendarEventId: 'owned-1',
      linkedEvent: { eventId: 'source-1', title: '周会', calendar: 'Work' }
    })
  })
})
