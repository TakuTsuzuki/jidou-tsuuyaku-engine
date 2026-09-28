import { describe, expect, it, vi } from 'vitest'
import { currentMeetingEvent, dueMeetingEvent, MeetingStartPrompt, promptKey } from '../src/main/meetingStartPrompt'
import type { OverlappingCalendarEvent } from '../src/main/calendarSync'

const NOW = Date.UTC(2026, 8, 23, 8)
const MIN = 60_000
const ev = (id: string, startOffsetMin: number, extra: Partial<OverlappingCalendarEvent> = {}): OverlappingCalendarEvent => ({
  eventId: id, title: id, startMs: NOW + startOffsetMin * MIN, endMs: NOW + (startOffsetMin + 30) * MIN,
  calendar: 'Work', allDay: false,
  attendees: [{ email: 'me@example.jp', isCurrentUser: true }, { email: 'kawakami@partner.co.jp', isCurrentUser: false }],
  ...extra
})

describe('S75 予定の開始時に「議事録を取りますか?」', () => {
  it('開始の 1 分前〜10 分後の、自分以外の出席者がいる予定だけを選ぶ', () => {
    const due = (events: OverlappingCalendarEvent[]) => dueMeetingEvent(events, NOW, new Set(), ['自動通訳くん'])?.eventId
    expect(due([ev('soon', 1)])).toBe('soon')
    expect(due([ev('late', -10)])).toBe('late')
    expect(due([ev('too-early', 2)])).toBeUndefined()
    expect(due([ev('too-late', -11)])).toBeUndefined()
    expect(due([ev('allday', 0, { allDay: true })])).toBeUndefined()
    expect(due([ev('mine', 0, { calendar: '自動通訳くん' })])).toBeUndefined()
    expect(due([ev('solo', 0, { attendees: [] })])).toBeUndefined()
    expect(due([ev('zoom', 0, { attendees: [], notes: 'https://zoom.us/j/123' })])).toBe('zoom')
    expect(due([ev('declined', 0, { attendees: [{ email: 'me@x', isCurrentUser: true, declined: true }, { email: 'a@y', isCurrentUser: false }] })])).toBeUndefined()
    expect(due([ev('far', -8), ev('near', 0)])).toBe('near')
  })

  it('同じ予定には一度だけ聞き、録音中・連携 OFF なら聞かない。押したら議事録を始める', async () => {
    let listening = false
    let enabled = true
    const ask = vi.fn()
    const startMinutes = vi.fn(async () => { listening = true })
    const prompt = new MeetingStartPrompt({
      enabled: () => enabled,
      listening: () => listening,
      listEvents: async () => [ev('mtg', 0)],
      ownCalendarTitles: () => [],
      ask,
      startMinutes,
      now: () => NOW
    })
    await prompt.tick()
    await prompt.tick()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0][0]).toMatchObject({ eventId: 'mtg' })
    ask.mock.calls[0][1]()
    expect(startMinutes).toHaveBeenCalledOnce()
    ask.mock.calls[0][1]()
    expect(startMinutes).toHaveBeenCalledOnce()

    const other = new MeetingStartPrompt({ enabled: () => enabled, listening: () => true, listEvents: async () => [ev('b', 0)], ownCalendarTitles: () => [], ask, startMinutes, now: () => NOW })
    await other.tick()
    enabled = false
    listening = false
    const off = new MeetingStartPrompt({ enabled: () => enabled, listening: () => listening, listEvents: async () => [ev('c', 0)], ownCalendarTitles: () => [], ask, startMinutes, now: () => NOW })
    await off.tick()
    expect(ask).toHaveBeenCalledOnce()
    expect(promptKey(ev('mtg', 0))).toBe(`mtg@${NOW}`)
  })

  it('予定の取得に失敗しても例外を外へ出さない(会議を妨げない)', async () => {
    const prompt = new MeetingStartPrompt({ enabled: () => true, listening: () => false, listEvents: async () => { throw new Error('access_denied') }, ownCalendarTitles: () => [], ask: vi.fn(), startMinutes: vi.fn(), now: () => NOW })
    await expect(prompt.tick()).resolves.toBeUndefined()
  })
})

describe('S75-3 通話の問いに添える「今の予定」', () => {
  it('会議らしい予定のうち、開始 1 分前〜終了までの時間帯にあるものを返す(開始が今に最も近いもの)', () => {
    const now = (events: OverlappingCalendarEvent[]) => currentMeetingEvent(events, NOW, ['自動通訳くん'])?.eventId
    expect(now([ev('running', -25)])).toBe('running')
    expect(now([ev('soon', 1)])).toBe('soon')
    expect(now([ev('later', 2)])).toBeUndefined()
    expect(now([ev('ended', -30)])).toBeUndefined()
    expect(now([ev('allday', -60, { allDay: true })])).toBeUndefined()
    // S74-9: 0:00〜24:00 の時間指定の予定は終日予定と同じ扱い
    expect(now([ev('dayblock', -60, { endMs: NOW + 23 * 60 * MIN })])).toBeUndefined()
    expect(now([ev('mine', -5, { calendar: '自動通訳くん' })])).toBeUndefined()
    expect(now([ev('solo', -5, { attendees: [] })])).toBeUndefined()
    expect(now([ev('long', -25), ev('next', 0)])).toBe('next')
  })
})
