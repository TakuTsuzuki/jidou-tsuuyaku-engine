/**
 * S70: the tip nudge ("おねだり"). Owner concept 2026-09-12: the app is free; people who have never
 * paid get one charming line a day, from day one, at a pause (launch / meeting end / minutes) — never
 * during a meeting, closable in one click, rotating through 100+ patterns (kuso-kora quotes, cats, a game). Anyone who paid
 * is asked weekly unless they switched it off; the monthly plan starts switched off. Personal and Commercial share this logic (no edition branch).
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
  /** Paying reveals a checkbox. 'default' = quiet for the gratitude window, then back; 'on' = keep reading; 'off' = never again (any payment unlocks the right to switch it off for good — owner design 2026-09-12: someone who paid to make it stop must be able to). */
  readonly optIn: 'default' | 'on' | 'off'
  /** Owner 2026-09-12 rev3: monthly supporters are never asked; ≥ ¥5,000 cumulative may switch it off for good. */
  readonly monthlySupportActive: boolean
  readonly cumulativePaidJpy: number
  /** Owner 2026-09-12 rev4: not a stranger's joke — the first line waits until the person has finished a couple of meetings. */
  readonly completedMeetings: number
}

export const TIP_NUDGE_RULES = {
  /** Owner 2026-09-12 (rev 2): no quiet month — free users get one a day, at launch. */
  quietDaysAfterInstall: 0,
  /** rev4: first contact only after this many finished meetings (value received first). */
  minCompletedMeetings: 2,
  snoozeDays: 14,
  /** Owner 2026-09-12 rev6: non-payers once a day; anyone who has paid (tip, ticket, monthly) once a week — "半年黙るのは寂しい" — unless they ticked 「表示しない」. */
  intervalDays: (hasPaid: boolean): number => (hasPaid ? 7 : 1),
  /** Owner 2026-09-12 rev5 (distance): three sincere asks, then a week of silence, then every trick. */
  sincereShows: 3,
  silenceDaysAfterSincere: 7,
  /** Games and the dating-sim join the pool only from this show on; before that, quotes and cats. */
  playfulFromShow: 10
} as const

const DAY_MS = 86_400_000

export type TipNudgeDecision =
  | { readonly kind: 'quiet'; readonly reason: 'paid_tier' | 'meeting' | 'first_month' | 'stranger' | 'opted_out' | 'monthly_supporter' | 'snoozed' | 'cooling' | 'too_soon' }
  | { readonly kind: 'show'; readonly pattern: TipNudgePattern; readonly index: number }

export function decideTipNudge(facts: TipNudgeFacts, patterns: readonly TipNudgePattern[] = TIP_NUDGE_PATTERNS): TipNudgeDecision {
  const days = (since: number): number => (facts.nowMs - since) / DAY_MS
  if (facts.meetingActive) return { kind: 'quiet', reason: 'meeting' }
  if (days(facts.installedAtMs) < TIP_NUDGE_RULES.quietDaysAfterInstall) return { kind: 'quiet', reason: 'first_month' }
  if (facts.completedMeetings < TIP_NUDGE_RULES.minCompletedMeetings) return { kind: 'quiet', reason: 'stranger' }
  // rev6: the switch exists only for people who paid. Monthly plan = ticked by default (quiet) but may be unticked;
  // one-time payers = unticked by default (weekly) and may tick it (never again).
  const hasPaid = facts.lastPaidAtMs !== null || facts.lastTicketAtMs !== null || facts.monthlySupportActive
  if (facts.optIn !== 'on') {
    if (hasPaid && facts.optIn === 'off') return { kind: 'quiet', reason: 'opted_out' }
    if (facts.monthlySupportActive) return { kind: 'quiet', reason: 'monthly_supporter' }
  }
  if (facts.snoozedUntilMs !== null && facts.nowMs < facts.snoozedUntilMs) return { kind: 'quiet', reason: 'snoozed' }
  // rev5 distance: after the third sincere ask, say nothing for a week. The silence is the only foreshadowing.
  const sincere = facts.shownCount < TIP_NUDGE_RULES.sincereShows
  if (facts.shownCount === TIP_NUDGE_RULES.sincereShows && facts.lastShownAtMs !== null && days(facts.lastShownAtMs) < TIP_NUDGE_RULES.silenceDaysAfterSincere) {
    return { kind: 'quiet', reason: 'cooling' }
  }
  if (facts.lastShownAtMs !== null && days(facts.lastShownAtMs) < TIP_NUDGE_RULES.intervalDays(hasPaid)) return { kind: 'quiet', reason: 'too_soon' }
  // Story arc: three sincere asks (stage 0), then the whole pool. The pool starts mild (quotes, cats, the odd confession);
  // games and the dating-sim join from playfulFromShow. No staged copy in between — the week of silence does that work.
  const playful = (p: TipNudgePattern): boolean => p.pose === 'game' || p.pose === 'galge'
  const playfulUnlocked = facts.shownCount >= TIP_NUDGE_RULES.playfulFromShow
  const staged = sincere ? patterns.filter((p) => p.stage === 0) : patterns.filter((p) => p.stage !== 0)
  const arc = staged.length > 0 ? staged : patterns
  const unlocked = playfulUnlocked ? arc : arc.filter((p) => !playful(p))
  const base = unlocked.length > 0 ? unlocked : arc
  const eligible = base.filter((p) => p.moments === undefined || p.moments.includes(facts.moment))
  // Once play is unlocked: right after a meeting favour play; at launch favour the light greeting (quotes, cats).
  const preferred = !playfulUnlocked ? eligible : facts.moment === 'meeting_ended' ? eligible.filter(playful) : eligible.filter((p) => !playful(p))
  const pool = preferred.length > 0 ? preferred : eligible.length > 0 ? eligible : base
  const offset = sincere ? facts.shownCount : facts.shownCount - TIP_NUDGE_RULES.sincereShows
  const index = offset % pool.length
  return { kind: 'show', pattern: pool[index]!, index }
}

export function snoozeUntil(nowMs: number): number {
  return nowMs + TIP_NUDGE_RULES.snoozeDays * DAY_MS
}

/** The checkbox exists only once the person has paid something (tip, ticket, or the monthly plan). */
export function tipNudgeOptInAvailable(lastPaidAtMs: number | null, lastTicketAtMs: number | null, monthlySupportActive = false): boolean {
  return lastPaidAtMs !== null || lastTicketAtMs !== null || monthlySupportActive
}

/** What the 「おねだりを表示しない」 box shows: monthly plan is ticked by default, one-time payers are not. */
export function tipNudgeHidden(optIn: 'default' | 'on' | 'off', monthlySupportActive: boolean): boolean {
  return optIn === 'off' || (optIn === 'default' && monthlySupportActive)
}


/** S71-5: qualify before evaluating the unchanged S70 cadence. */
export function decideEligibleTipNudge(eligible: boolean, facts: TipNudgeFacts, patterns: readonly TipNudgePattern[] = TIP_NUDGE_PATTERNS): TipNudgeDecision {
  return eligible ? decideTipNudge(facts, patterns) : { kind: 'quiet', reason: 'paid_tier' }
}
