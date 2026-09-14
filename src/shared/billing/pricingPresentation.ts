/**
 * S68-5: typed reader for the pricing presentation projection v2
 * (`src/shared/commercial-pricing-preview.json`, generated from root docs/business/pricing-policy.json
 * owner-9 by root scripts/pricing-display-contract.mjs). Presentation only; never a purchase authority.
 * Key shape fixed with the pricing session on 2026-09-12. Any deviation reads as `null` so the surface
 * shows "price list unavailable" instead of a wrong number (CORE-6: bounded, display-only).
 */
import {
  parseLocalAllowance,
  type CustomerSetTerm,
  type LocalAllowance,
  type SupportCadence
} from './flexiblePricing'

export const PRICING_PRESENTATION_SCHEMA_V2 = 'JidoTsuyakuPricingPresentation/v2'

export interface PricingPerkPresentation {
  /** Must equal the server `feature_code` (entitlement source `cumulative_paid`); labels are engine i18n. */
  readonly featureCode: string
  readonly thresholdCumulativePaidJpy: number
}

export type Tier = 'free' | 'basic' | 'pro'
export type PricingModel = 'doors' | 'tiers'
export interface TierPresentation {
  readonly priceJpy: number
  readonly localMonthlyHours: number | null
  readonly includedBoostSenPerMonth: number
  readonly pricePlaceholder?: boolean
}
export type TiersPresentation = Readonly<Record<Tier, TierPresentation>> & {
  readonly resetDayOfMonth: number
  readonly typicalHoursPer1000Jpy: number
}

export interface PricingPresentationV2 {
  readonly pricingModel: { readonly active: PricingModel; readonly options: readonly PricingModel[] }
  readonly tiers: TiersPresentation | null
  readonly policyVersion: string
  readonly liveSaleAllowed: boolean
  readonly local: { readonly allowance: LocalAllowance; readonly hourCapConfigurable: boolean }
  readonly boost: {
    readonly ticketPriceJpy: number
    readonly creditSen: number
    readonly validityDays: number
    readonly hourEstimatePhrase: string
    /** Owner 2026-09-13: ticket sets (1 / 3 / 5) with a small discount. False = one price for any quantity. */
    readonly volumeDiscount: boolean
    /** Ascending ticket counts; the 1-ticket entry equals ticketPriceJpy. Per-ticket price never rises with the count. */
    readonly bundles: readonly { readonly tickets: number; readonly priceJpy: number }[]
    /** Owner 2026-09-12: customer-set top-up INTO credit (1 yen = 1 yen, 180-day lot). Null when the policy has no top-up. */
    readonly topUp: CustomerSetTerm | null
    /** Amounts at or above this require a second explicit confirmation before checkout (S68-6). Null = not published yet. */
    readonly topUpHighAmountDoubleConfirmationJpy: number | null
  }
  /** Owner 2026-09-12 rev5: the monthly plan (¥500). Quiets the nudge; cancellable any time. Null = not offered. */
  readonly monthlyPlan: { readonly priceJpy: number } | null
  readonly support: {
    readonly terms: readonly CustomerSetTerm[]
    readonly grantsBoostBalance: false
    readonly perks: readonly PricingPerkPresentation[]
    readonly highAmountDoubleConfirmationJpy: number | null
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const positiveInt = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0
const nonNegativeInt = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const CADENCES: readonly SupportCadence[] = ['one_time', 'monthly']

export function parsePricingPresentationV2(value: unknown): PricingPresentationV2 | null {
  if (!record(value) || value.schemaVersion !== PRICING_PRESENTATION_SCHEMA_V2) return null
  if (typeof value.policyVersion !== 'string' || value.policyVersion.length === 0) return null
  if (typeof value.liveSaleAllowed !== 'boolean') return null
  const local = value.local
  const boost = value.boost
  const support = value.support
  if (!record(local) || !record(boost) || !record(support)) return null
  if (typeof local.hourCapConfigurable !== 'boolean') return null
  const model = value.pricingModel === undefined ? { active: 'doors', options: ['doors'] } : value.pricingModel
  const isModel = (v: unknown): v is PricingModel => v === 'doors' || v === 'tiers'
  if (!record(model) || !isModel(model.active) || !Array.isArray(model.options) ||
      !model.options.every(isModel) || !model.options.includes(model.active) || new Set(model.options).size !== model.options.length) return null
  const pricingModel = { active: model.active, options: model.options as PricingModel[] }
  let monthlyPlan: { priceJpy: number } | null = null
  if (value.doors !== undefined) {
    if (!record(value.doors)) return null
    const plan = value.doors.monthlyPlan
    if (plan !== undefined && plan !== null) {
      if (!record(plan) || !positiveInt(plan.priceJpy)) return null
      monthlyPlan = { priceJpy: plan.priceJpy }
    }
  }
  let tiers: TiersPresentation | null = null
  if (value.tiers !== undefined) {
    const data = value.tiers
    const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    if (!record(data) || data.resetDayOfMonth !== 1 || !positive(data.typicalHoursPer1000Jpy)) return null
    const rows = {} as Record<Tier, TierPresentation>
    for (const tier of ['free', 'basic', 'pro'] as const) {
      const row = data[tier]
      if (!record(row) || !nonNegativeInt(row.priceJpy) || !nonNegativeInt(row.includedBoostSenPerMonth) ||
          !(row.localMonthlyHours === null || positive(row.localMonthlyHours)) ||
          (row.pricePlaceholder !== undefined && typeof row.pricePlaceholder !== 'boolean')) return null
      rows[tier] = { priceJpy: row.priceJpy, localMonthlyHours: row.localMonthlyHours,
        includedBoostSenPerMonth: row.includedBoostSenPerMonth,
        ...(row.pricePlaceholder === undefined ? {} : { pricePlaceholder: row.pricePlaceholder as boolean }) }
    }
    tiers = { resetDayOfMonth: data.resetDayOfMonth, typicalHoursPer1000Jpy: data.typicalHoursPer1000Jpy, ...rows }
  }
  if (pricingModel.active === 'tiers' && tiers === null) return null
  if (!positiveInt(boost.ticketPriceJpy) || !positiveInt(boost.creditSen) || !positiveInt(boost.validityDays)) return null
  if (typeof boost.hourEstimatePhrase !== 'string' || boost.hourEstimatePhrase.length === 0) return null
  if (typeof boost.volumeDiscount !== 'boolean') return null
  const bundles: { tickets: number; priceJpy: number }[] = []
  if (boost.bundles !== undefined) {
    if (!Array.isArray(boost.bundles) || boost.bundles.length === 0) return null
    for (const entry of boost.bundles) {
      if (!record(entry) || !positiveInt(entry.tickets) || !positiveInt(entry.priceJpy)) return null
      bundles.push({ tickets: entry.tickets, priceJpy: entry.priceJpy })
    }
    if (bundles[0]!.tickets !== 1 || bundles[0]!.priceJpy !== (boost.ticketPriceJpy as number)) return null
    for (let i = 1; i < bundles.length; i++) {
      const prev = bundles[i - 1]!, cur = bundles[i]!
      if (cur.tickets <= prev.tickets || cur.priceJpy / cur.tickets > prev.priceJpy / prev.tickets) return null
    }
  } else {
    bundles.push({ tickets: 1, priceJpy: boost.ticketPriceJpy })
  }
  const unitJpy = boost.ticketPriceJpy as number
  if (boost.volumeDiscount === false && bundles.some((b) => b.priceJpy !== b.tickets * unitJpy)) return null
  let topUp: CustomerSetTerm | null = null
  let topUpThreshold: number | null = null
  if (boost.topUp !== undefined) {
    if (!record(boost.topUp) || !nonNegativeInt(boost.topUp.minJpy) || !nonNegativeInt(boost.topUp.maxJpy) ||
      boost.topUp.minJpy > boost.topUp.maxJpy) return null
    topUp = { kind: 'customer_set', minJpy: boost.topUp.minJpy, maxJpy: boost.topUp.maxJpy, cadence: 'one_time' }
    if (boost.topUp.highAmountDoubleConfirmationJpy !== undefined) {
      if (!positiveInt(boost.topUp.highAmountDoubleConfirmationJpy)) return null
      topUpThreshold = boost.topUp.highAmountDoubleConfirmationJpy
    }
  }
  if (support.kind !== 'customer_set' || support.grantsBoostBalance !== false) return null
  if (!nonNegativeInt(support.minJpy) || !nonNegativeInt(support.maxJpy) || support.minJpy > support.maxJpy) return null
  if (!Array.isArray(support.cadences) || support.cadences.length === 0 ||
    !support.cadences.every((cadence) => CADENCES.includes(cadence as SupportCadence))) return null
  if (!Array.isArray(support.perks)) return null
  let supportThreshold: number | null = null
  if (support.highAmountDoubleConfirmationJpy !== undefined) {
    if (!positiveInt(support.highAmountDoubleConfirmationJpy)) return null
    supportThreshold = support.highAmountDoubleConfirmationJpy
  }
  const perks: PricingPerkPresentation[] = []
  for (const perk of support.perks) {
    if (!record(perk) || typeof perk.featureCode !== 'string' || perk.featureCode.length === 0) return null
    if (!positiveInt(perk.thresholdCumulativePaidJpy)) return null
    perks.push({ featureCode: perk.featureCode, thresholdCumulativePaidJpy: perk.thresholdCumulativePaidJpy })
  }
  return {
    pricingModel,
    tiers,
    policyVersion: value.policyVersion,
    liveSaleAllowed: value.liveSaleAllowed,
    local: { allowance: parseLocalAllowance(local.allowance), hourCapConfigurable: local.hourCapConfigurable },
    boost: {
      ticketPriceJpy: boost.ticketPriceJpy,
      creditSen: boost.creditSen,
      validityDays: boost.validityDays,
      hourEstimatePhrase: boost.hourEstimatePhrase,
      volumeDiscount: boost.volumeDiscount,
      bundles,
      topUp,
      topUpHighAmountDoubleConfirmationJpy: topUpThreshold
    },
    monthlyPlan,
    support: {
      terms: (support.cadences as SupportCadence[]).map((cadence) => ({
        kind: 'customer_set' as const, minJpy: support.minJpy as number, maxJpy: support.maxJpy as number, cadence
      })),
      grantsBoostBalance: false,
      perks,
      highAmountDoubleConfirmationJpy: supportThreshold
    }
  }
}
