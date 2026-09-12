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

export interface PricingPresentationV2 {
  readonly policyVersion: string
  readonly liveSaleAllowed: boolean
  readonly local: { readonly allowance: LocalAllowance; readonly hourCapConfigurable: boolean }
  readonly boost: {
    readonly ticketPriceJpy: number
    readonly creditSen: number
    readonly validityDays: number
    readonly hourEstimatePhrase: string
    readonly volumeDiscount: false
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
  let monthlyPlan: { priceJpy: number } | null = null
  if (value.monthlyPlan !== undefined && value.monthlyPlan !== null) {
    if (!record(value.monthlyPlan) || !positiveInt(value.monthlyPlan.priceJpy)) return null
    monthlyPlan = { priceJpy: value.monthlyPlan.priceJpy }
  }
  if (!positiveInt(boost.ticketPriceJpy) || !positiveInt(boost.creditSen) || !positiveInt(boost.validityDays)) return null
  if (typeof boost.hourEstimatePhrase !== 'string' || boost.hourEstimatePhrase.length === 0) return null
  if (boost.volumeDiscount !== false) return null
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
    policyVersion: value.policyVersion,
    liveSaleAllowed: value.liveSaleAllowed,
    local: { allowance: parseLocalAllowance(local.allowance), hourCapConfigurable: local.hourCapConfigurable },
    boost: {
      ticketPriceJpy: boost.ticketPriceJpy,
      creditSen: boost.creditSen,
      validityDays: boost.validityDays,
      hourEstimatePhrase: boost.hourEstimatePhrase,
      volumeDiscount: false,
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
