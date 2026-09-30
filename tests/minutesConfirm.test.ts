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
    settings: { ...DEFAULT_SETTINGS, calendarSync: true, calendarTargetId: 'cal-work', myCalendarIds: ['cal-mine'], uiLanguage: 'zh-Hans' },
    calendarEventOf: () => ({ eventId: 'owned-1', calendarId: 'cal-work' }),
    setCalendarEvent: vi.fn(),
    candidateEventIdOf: () => null,
    linkedEventOf: () => null,
    linkedNoneOf: () => false,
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
    // S78-3: 「紐付けない」は「新しい予定」(null)と区別して残す
    expect(d.setLinkedEvent).toHaveBeenCalledWith(STAMP, choice.kind === 'link'
      ? { eventId: 'source-1', title: '周会', calendar: '工作' }
      : choice.kind === 'none' ? 'none' : null)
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

  it('OFF・自分のカレンダーが未設定・未許可は候補を読まない', async () => {
    const offRun = vi.fn()
    await expect(listMinutesCalendarCandidates(STAMP, deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: false, myCalendarIds: ['cal-mine'], uiLanguage: 'ja' }, run: offRun })))
      .resolves.toMatchObject({ candidates: [], myCalendarsSet: true })
    expect(offRun).not.toHaveBeenCalled()
    // S78-4: 未設定なら helper を呼ばず、確定シートが「自分のカレンダーを選ぶ」導線を出せるよう未設定を返す
    const unsetRun = vi.fn()
    await expect(listMinutesCalendarCandidates(STAMP, deps({ settings: { ...DEFAULT_SETTINGS, calendarSync: true, myCalendarIds: null, uiLanguage: 'ja' }, run: unsetRun })))
      .resolves.toMatchObject({ candidates: [], myCalendarsSet: false })
    expect(unsetRun).not.toHaveBeenCalled()
    const deniedRun = vi.fn(async (_command: string) => ({ authorization: 'notDetermined' }))
    await expect(listMinutesCalendarCandidates(STAMP, deps({ run: deniedRun }))).resolves.toMatchObject({ candidates: [], myCalendarsStale: false })
    expect(deniedRun.mock.calls.map(([command]) => command)).not.toContain('overlapping')
  })

  it('自分のカレンダーだけを読み、アプリが書いた予定を除き、開始候補を先頭にする', async () => {
    const calls: unknown[] = []
    const d = deps({
      candidateEventIdOf: () => 'start',
      run: async (command, input) => {
        calls.push([command, input])
        return command === 'status' ? { authorization: 'fullAccess' } : { events: [
          { eventId: 'owned-1', calendarId: 'cal-mine', title: '📝 周会 (草稿)', calendar: 'Work', startMs: T0, endMs: T0 + 30 * 60_000, url: 'jido://note/0c9f1f5e-1111-4222-8333-944455556666' },
          { eventId: 'start', calendarId: 'cal-mine', title: '开始候选', calendar: 'Work', startMs: T0, endMs: T0 + 30 * 60_000 },
          { eventId: 'best', calendarId: 'cal-mine', title: '大会', calendar: 'Work', startMs: T0, endMs: T0 + 25 * 60_000 }
        ] }
      }
    })
    const result = await listMinutesCalendarCandidates(STAMP, d)
    expect(result.candidates.map(event => event.eventId)).toEqual(['start', 'best'])
    expect(calls[1]).toEqual(['overlapping', expect.objectContaining({ calendarIds: ['cal-mine'] })])
  })

  it('S78-3 利用者が紐付けた予定を開始時の推定より先に出す。自分のカレンダーに無い保存済み ID は使わない', async () => {
    const run = async (command: string) => command === 'status' ? { authorization: 'fullAccess' } : { events: [
      { eventId: 'auto', calendarId: 'cal-mine', title: '推定', calendar: 'Work', startMs: T0, endMs: T0 + 30 * 60_000 },
      { eventId: 'linked', calendarId: 'cal-mine', title: '利用者が選んだ', calendar: 'Work', startMs: T0, endMs: T0 + 30 * 60_000 }
    ] }
    const linked = await listMinutesCalendarCandidates(STAMP, deps({
      run, candidateEventIdOf: () => 'auto', linkedEventOf: () => ({ eventId: 'linked', title: '利用者が選んだ', calendar: 'Work' })
    }))
    expect(linked.candidates[0].eventId).toBe('linked')
    // 以前に拾った同僚の予定 ID(自分のカレンダーに無い)は先頭にならない
    const legacy = await listMinutesCalendarCandidates(STAMP, deps({ run, candidateEventIdOf: () => 'colleague-day-off' }))
    expect(legacy.candidates.map(event => event.eventId)).toEqual(['auto', 'linked'])
  })

  it('record-get は history-meta の事実だけを返す(紐付け・紐付けないの選択を含む)', async () => {
    const linkedEvent = { eventId: 'source', title: '周会', calendar: 'Work' }
    await expect(getMinutesRecord(STAMP, deps({ linkedEventOf: () => linkedEvent, confirmedAtOf: () => 'now' })))
      .resolves.toEqual({ confirmedAt: 'now', linkedEvent, linkedNone: false, calendarEvent: { eventId: 'owned-1', calendarId: 'cal-work' } })
  })

  it('S78-4 保存した自分のカレンダーが消えていれば(全同期で ID が変わる)、候補が無い理由として失効を返す', async () => {
    const run = async (command: string) => command === 'status' ? { authorization: 'fullAccess' }
      : command === 'calendars' ? { calendars: [{ id: 'cal-new-id', title: 'tsuzuki@epistra.jp', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', allowsContentModifications: true }] }
        : { events: [] }
    await expect(listMinutesCalendarCandidates(STAMP, deps({ run }))).resolves.toMatchObject({ candidates: [], myCalendarsSet: false, myCalendarsStale: true })
  })

  it('S78-3 利用者が「紐付けない」を選んだノートは、候補の先頭に開始時の推定を置かない', async () => {
    const run = async (command: string) => command === 'status' ? { authorization: 'fullAccess' } : { events: [
      { eventId: 'best', calendarId: 'cal-mine', title: '一致', calendar: 'Work', startMs: T0, endMs: T0 + 25 * 60_000 },
      { eventId: 'auto', calendarId: 'cal-mine', title: '推定', calendar: 'Work', startMs: T0 - 60 * 60_000, endMs: T0 + 3 * 60 * 60_000 }
    ] }
    const result = await listMinutesCalendarCandidates(STAMP, deps({ run, candidateEventIdOf: () => 'auto', linkedNoneOf: () => true }))
    expect(result.candidates[0].eventId).toBe('best')
  })
})
