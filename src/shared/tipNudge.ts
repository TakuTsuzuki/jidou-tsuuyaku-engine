/**
 * S70: the tip nudge ("おねだり"). Owner concept 2026-09-12: the app is free; after a quiet first
 * month, people who have never paid get a charming one-liner asking for a tip — never during a
 * meeting, only at a pause, closable in one click, rotating through many patterns. Boost users and
 * recent supporters are never asked. Personal and Commercial share this logic (no edition branch).
 * Pure: facts in, decision out. Persistence and moments live in the renderer.
 */
import { TIP_NUDGE_PATTERNS, type TipNudgePattern } from './tipNudgeCopy'

export type TipNudgeMoment = 'app_opened' | 'meeting_ended' | 'minutes_opened'

export interface TipNudgeFacts {
  readonly nowMs: number
  readonly installedAtMs: number
  /** Any payment: ticket or support. Null = never paid. */
  readonly lastPaidAtMs: number | null
  /** Boost ticket purchase; recent buyers are never nudged. */
  readonly lastTicketAtMs: number | null
  readonly lastShownAtMs: number | null
  readonly snoozedUntilMs: number | null
  readonly shownCount: number
  readonly meetingActive: boolean
  readonly moment: TipNudgeMoment
  /** Owner 2026-09-12: paying reveals a checkbox; default after payment = off (gratitude window), 'on' = keep reading, 'off' = never. */
  readonly optIn: 'default' | 'on' | 'off'
}

export const TIP_NUDGE_RULES = {
  quietDaysAfterInstall: 30,
  /** A supporter is left alone for this long after paying anything ("100円で1年" gets asked again after this). */
  gratitudeDaysAfterPayment: 180,
  /** Ticket buyers are Boost users: leave them alone for this long after the last ticket. */
  boostGraceDays: 90,
  snoozeDays: 14,
  /** Gentle at first, then a little more often (never more than once a day). */
  intervalDays: (shownCount: number): number => (shownCount < 3 ? 7 : shownCount < 10 ? 3 : 1)
} as const

const DAY_MS = 86_400_000

export type TipNudgeDecision =
  | { readonly kind: 'quiet'; readonly reason: 'meeting' | 'first_month' | 'opted_out' | 'boost_user' | 'recent_supporter' | 'snoozed' | 'too_soon' }
  | { readonly kind: 'show'; readonly pattern: TipNudgePattern; readonly index: number }

export function decideTipNudge(facts: TipNudgeFacts, patterns: readonly TipNudgePattern[] = TIP_NUDGE_PATTERNS): TipNudgeDecision {
  const days = (since: number): number => (facts.nowMs - since) / DAY_MS
  if (facts.meetingActive) return { kind: 'quiet', reason: 'meeting' }
  if (days(facts.installedAtMs) < TIP_NUDGE_RULES.quietDaysAfterInstall) return { kind: 'quiet', reason: 'first_month' }
  if (facts.optIn === 'off') return { kind: 'quiet', reason: 'opted_out' }
  if (facts.optIn !== 'on') {
    if (facts.lastTicketAtMs !== null && days(facts.lastTicketAtMs) < TIP_NUDGE_RULES.boostGraceDays) return { kind: 'quiet', reason: 'boost_user' }
    if (facts.lastPaidAtMs !== null && days(facts.lastPaidAtMs) < TIP_NUDGE_RULES.gratitudeDaysAfterPayment) return { kind: 'quiet', reason: 'recent_supporter' }
  }
  if (facts.snoozedUntilMs !== null && facts.nowMs < facts.snoozedUntilMs) return { kind: 'quiet', reason: 'snoozed' }
  if (facts.lastShownAtMs !== null && days(facts.lastShownAtMs) < TIP_NUDGE_RULES.intervalDays(facts.shownCount)) return { kind: 'quiet', reason: 'too_soon' }
  const eligible = patterns.filter((p) => p.moments === undefined || p.moments.includes(facts.moment))
  const pool = eligible.length > 0 ? eligible : patterns
  const index = facts.shownCount % pool.length
  return { kind: 'show', pattern: pool[index]!, index }
}

export function snoozeUntil(nowMs: number): number {
  return nowMs + TIP_NUDGE_RULES.snoozeDays * DAY_MS
}

/** The opt-in checkbox exists only once the person has paid something. */
export function tipNudgeOptInAvailable(lastPaidAtMs: number | null, lastTicketAtMs: number | null): boolean {
  return lastPaidAtMs !== null || lastTicketAtMs !== null
}
