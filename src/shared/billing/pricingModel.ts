import type { LocalAllowance } from './flexiblePricing'
import type { PricingModel, PricingPresentationV2, Tier } from './pricingPresentation'
export type { Tier } from './pricingPresentation'
export type PricingLabel = readonly [ja: string, en: string]
const TIER_NAMES: Record<Tier, PricingLabel> = { free: ['フリー', 'Free'], basic: ['ベーシック', 'Basic'], pro: ['プロ', 'Pro'] }
export interface PricingModelFacts {
  readonly tier: Tier
  readonly localUsedSecondsThisMonth: number | null
  readonly balanceJpy: number | null
}
/** Preview-only input is produced behind the main process fixture guard. No purchase authority. */
export interface PricingModelOverride {
  readonly model?: PricingModel
  readonly tier?: Tier
  readonly localUsedSecondsThisMonth?: number
}
export interface PlanRow {
  readonly tier: Tier
  readonly name: PricingLabel
  readonly priceJpy: number
  readonly localHours: number | null
  readonly boostHours: number
}
export interface PricingModelView {
  readonly model: PricingModel
  readonly sidebarFoot: { readonly label: PricingLabel; readonly action: PricingLabel; readonly beta: boolean }
  readonly doorB: { readonly kind: 'power_up' } | { readonly kind: 'plans'; readonly selected: Tier; readonly rows: readonly PlanRow[] }
  readonly showBalanceBlock: boolean
  readonly profileMeters: {
    readonly local: { readonly usedHours: number | null; readonly limitHours: number | null; readonly resetDay: number | null }
    readonly cloud: { readonly balanceJpy: number; readonly hours: number } | null
  } | null
  readonly tipNudgeEligible: boolean
  readonly localAllowance: LocalAllowance
}
/** Server tier identifiers are not contracted yet; keep the replaceable mapping here (S71, CORE-0b). */
export function tierFromProfilePlan(plan: string | null): Tier {
  return plan === 'basic' || plan === 'pro' ? plan : 'free'
}
export function pricingModelView(preview: PricingPresentationV2 | null, facts: PricingModelFacts): PricingModelView {
  const tiers = preview?.tiers
  if (preview?.pricingModel.active !== 'tiers' || !tiers) return {
    model: 'doors', sidebarFoot: { label: ['無料プラン', 'Free plan'], action: ['パワーアップ', 'Power up'], beta: true },
    doorB: { kind: 'power_up' }, profileMeters: null, showBalanceBlock: true, tipNudgeEligible: true, localAllowance: { kind: 'unlimited' }
  }
  const hours = (sen: number): number => sen / 100000 * tiers.typicalHoursPer1000Jpy
  const limitHours = facts.tier === 'free' ? tiers.free.localMonthlyHours : null
  const used = facts.localUsedSecondsThisMonth
  return {
    model: 'tiers', sidebarFoot: { label: TIER_NAMES[facts.tier], action: ['プラン', 'Plans'], beta: false },
    doorB: { kind: 'plans', selected: facts.tier, rows: (['free', 'basic', 'pro'] as const).map(tier => ({
      tier, name: TIER_NAMES[tier], priceJpy: tiers[tier].priceJpy, localHours: tiers[tier].localMonthlyHours,
      boostHours: hours(tiers[tier].includedBoostSenPerMonth)
    })) },
    showBalanceBlock: false,
    profileMeters: {
      local: { usedHours: used !== null && Number.isFinite(used) && used >= 0 ? used / 3600 : null, limitHours, resetDay: limitHours === null ? null : tiers.resetDayOfMonth },
      cloud: facts.balanceJpy !== null && Number.isFinite(facts.balanceJpy) && facts.balanceJpy >= 0
        ? { balanceJpy: facts.balanceJpy, hours: hours(facts.balanceJpy * 100) } : null
    },
    tipNudgeEligible: facts.tier === 'free',
    localAllowance: limitHours === null ? { kind: 'unlimited' } : { kind: 'monthly_hours', hours: limitHours }
  }
}
