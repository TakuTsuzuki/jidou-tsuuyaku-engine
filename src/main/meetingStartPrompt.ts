import type { OverlappingCalendarEvent } from './calendarSync'

/**
 * S75: 予定の開始時に「議事録を取りますか?」と聞く(owner 2026-09-23。録音の開始が会議開始から 25 分遅れ、
 * 冒頭が残らなかった実地所見から)。問いは「録音しますか」ではなく議事録を取るか(録音の保存=S47 とは別の操作)。
 *
 * 予定は自分のカレンダーの会議の予定だけ(S78-2 の関門が、その日の枠・辞退・取り消し・アプリが書いた予定を除いて渡す)。
 * そのうえで通知で割り込むのは、開始の直前〜直後で、自分以外の出席者がいるか会議 URL がある予定だけ。
 * 同じ予定(ID+開始時刻)には一度だけ聞く。会議中(録音中)は聞かない。
 */
export const MEETING_PROMPT_LEAD_MS = 60_000
export const MEETING_PROMPT_GRACE_MS = 10 * 60_000

const MEETING_URL = /(zoom\.us\/|meet\.google\.com\/|teams\.microsoft\.com\/|teams\.live\.com\/|webex\.com\/|whereby\.com\/|around\.co\/)/iu

export function promptKey(event: OverlappingCalendarEvent): string {
  return `${event.eventId ?? event.title}@${event.startMs}`
}

/** 通知で割り込む価値のある予定: 自分以外の出席者か会議 URL がある(会議の予定の形は関門で判定済み) */
function isMeetingLike(event: OverlappingCalendarEvent): boolean {
  const hasOthers = (event.attendees ?? []).some((attendee) => !attendee.isCurrentUser && !attendee.declined)
  return hasOthers || MEETING_URL.test(`${event.title}\n${event.notes ?? ''}`)
}

/** 複数あれば開始が今に最も近いもの */
const nearestStart = (events: OverlappingCalendarEvent[], nowMs: number): OverlappingCalendarEvent | null =>
  events.sort((a, b) => Math.abs(a.startMs - nowMs) - Math.abs(b.startMs - nowMs))[0] ?? null

export function dueMeetingEvent(
  events: readonly OverlappingCalendarEvent[],
  nowMs: number,
  asked: ReadonlySet<string>
): OverlappingCalendarEvent | null {
  return nearestStart(events.filter((event) =>
    !asked.has(promptKey(event)) &&
    event.startMs <= nowMs + MEETING_PROMPT_LEAD_MS && event.startMs >= nowMs - MEETING_PROMPT_GRACE_MS && event.endMs > nowMs &&
    isMeetingLike(event)), nowMs)
}

/** S75-3: 通話の問いに添える今の予定。会議らしい予定のうち開始 1 分前〜終了の時間帯にあるもの */
export function currentMeetingEvent(
  events: readonly OverlappingCalendarEvent[],
  nowMs: number
): OverlappingCalendarEvent | null {
  return nearestStart(events.filter((event) =>
    event.startMs <= nowMs + MEETING_PROMPT_LEAD_MS && event.endMs > nowMs && isMeetingLike(event)), nowMs)
}

export interface MeetingStartPromptPorts {
  enabled(): boolean
  listening(): boolean
  /** S78-2: 自分のカレンダーの会議の予定(listMyMeetingEvents) */
  listEvents(window: { startMs: number; endMs: number }): Promise<OverlappingCalendarEvent[]>
  ask(event: OverlappingCalendarEvent, accept: () => void): void
  startMinutes(): Promise<unknown>
  now(): number
}

/** 1 分ごとに確かめる。失敗(許可なし・helper 失敗)は黙って次回へ。会議を妨げない */
export class MeetingStartPrompt {
  private readonly asked = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(private readonly ports: MeetingStartPromptPorts, private readonly intervalMs = 60_000) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick() }, this.intervalMs)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(): Promise<void> {
    if (this.running || !this.ports.enabled() || this.ports.listening()) return
    this.running = true
    try {
      const now = this.ports.now()
      const events = await this.ports.listEvents({ startMs: now - MEETING_PROMPT_GRACE_MS, endMs: now + MEETING_PROMPT_LEAD_MS })
      const event = dueMeetingEvent(events, now, this.asked)
      if (!event || this.ports.listening()) return
      this.asked.add(promptKey(event))
      this.ports.ask(event, () => {
        if (!this.ports.listening()) void this.ports.startMinutes()
      })
    } catch {
      // 許可なし・helper 失敗は次回に持ち越す
    } finally {
      this.running = false
    }
  }
}
