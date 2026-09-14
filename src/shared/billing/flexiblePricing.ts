/**
 * S68: expression of the 2026-09-12 pricing direction (owner): on-device processing is free for
 * everyone with no plan boundary, Boost is prepaid credit (1,000-yen tickets plus a customer-set top-up
 * into credit, owner 2026-09-12), support is a customer-set amount received as a service consideration
 * (never converted to credit), and perks unlock from the server's cumulative-paid entitlements. Platform canon: kakigori-server docs/v2 R-46/R-47,
 * BUSINESS-DESIGN §2.3/§7. Engine canon: root docs/planning/CODEBASE-STRUCTURE-PLAN-2026-09-12.md §2-4,
 * DEC-36/DEC-37. Pure functions only; amounts are tax-included JPY integers.
 */

// ---- S68-1 on-device allowance (DEC-37: N is configurable, today N = none) ----

export type LocalAllowance =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'monthly_hours'; readonly hours: number }

export const DEFAULT_LOCAL_ALLOWANCE: LocalAllowance = { kind: 'unlimited' }

export type LocalAllowanceState =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'remaining'; readonly hours: number; readonly remainingSeconds: number }
  | { readonly kind: 'exhausted'; readonly hours: number }

/** Policy input (pricing-policy presentation). Anything malformed falls back to unlimited (never fail-closed on a display fact). */
export function parseLocalAllowance(value: unknown): LocalAllowance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_LOCAL_ALLOWANCE
  const record = value as Record<string, unknown>
  if (record.kind === 'unlimited') return { kind: 'unlimited' }
  if (record.kind === 'monthly_hours' && typeof record.hours === 'number' && Number.isFinite(record.hours) && (record.hours as number) > 0) {
    return { kind: 'monthly_hours', hours: record.hours as number }
  }
  return DEFAULT_LOCAL_ALLOWANCE
}

export function localAllowanceState(allowance: LocalAllowance, usedSecondsThisMonth: number): LocalAllowanceState {
  if (allowance.kind === 'unlimited') return { kind: 'unlimited' }
  const used = Number.isFinite(usedSecondsThisMonth) && usedSecondsThisMonth > 0 ? usedSecondsThisMonth : 0
  const remainingSeconds = Math.max(0, allowance.hours * 3600 - used)
  return remainingSeconds > 0
    ? { kind: 'remaining', hours: allowance.hours, remainingSeconds }
    : { kind: 'exhausted', hours: allowance.hours }
}

// ---- S68-2 customer-set support amount (service consideration, never credit) ----

/** Operator outer range (BUSINESS-DESIGN §2.3). A product declares min/max inside it. */
export const CUSTOMER_SET_OUTER_RANGE_JPY = { min: 0, max: 1_000_000 } as const

export type SupportCadence = 'one_time' | 'monthly'

export interface CustomerSetTerm {
  readonly kind: 'customer_set'
  readonly minJpy: number
  readonly maxJpy: number
  readonly cadence: SupportCadence
}

export function validCustomerSetTerm(term: CustomerSetTerm): boolean {
  return Number.isInteger(term.minJpy) && Number.isInteger(term.maxJpy) &&
    term.minJpy >= CUSTOMER_SET_OUTER_RANGE_JPY.min && term.maxJpy <= CUSTOMER_SET_OUTER_RANGE_JPY.max &&
    term.minJpy <= term.maxJpy && (term.cadence === 'one_time' || term.cadence === 'monthly')
}

export type CustomerSetAmountDecision =
  | { readonly kind: 'checkout'; readonly amountJpy: number; readonly cadence: SupportCadence }
  /** 0 yen is recorded as a free grant server-side and never sent to the PSP: the UI keeps the user on the free path. */
  | { readonly kind: 'free_continue' }
  | { readonly kind: 'invalid'; readonly reason: 'invalid_term' | 'not_integer' | 'below_min' | 'above_max' }

export function decideCustomerSetAmount(input: number, term: CustomerSetTerm): CustomerSetAmountDecision {
  if (!validCustomerSetTerm(term)) return { kind: 'invalid', reason: 'invalid_term' }
  if (!Number.isInteger(input)) return { kind: 'invalid', reason: 'not_integer' }
  if (input < term.minJpy) return { kind: 'invalid', reason: 'below_min' }
  if (input > term.maxJpy) return { kind: 'invalid', reason: 'above_max' }
  if (input === 0) return { kind: 'free_continue' }
  return { kind: 'checkout', amountJpy: input, cadence: term.cadence }
}

// ---- S68-6 high-amount double confirmation (owner 2026-09-12: the product shows a second explicit confirmation) ----

export type HighAmountConfirmation = { readonly kind: 'proceed' } | { readonly kind: 'confirm_again'; readonly amountJpy: number; readonly thresholdJpy: number }

/** Threshold comes from the server product setting (projected in the pricing presentation); null = no second step. */
export function decideHighAmountConfirmation(amountJpy: number, thresholdJpy: number | null): HighAmountConfirmation {
  if (thresholdJpy === null || !Number.isFinite(thresholdJpy) || amountJpy < thresholdJpy) return { kind: 'proceed' }
  return { kind: 'confirm_again', amountJpy, thresholdJpy }
}

// ---- S68-3 feature entitlements (generic; cumulative_paid is not special-cased) ----

export interface FeatureEntitlement {
  readonly featureCode: string
  readonly sourceKind: string
}

/** `/api/me.feature_entitlements` is optional and additive; absence or malformed rows read as "no perk". */
export function parseFeatureEntitlements(value: unknown): readonly FeatureEntitlement[] {
  if (!Array.isArray(value)) return []
  const parsed: FeatureEntitlement[] = []
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const record = row as Record<string, unknown>
    if (typeof record.feature_code !== 'string' || record.feature_code.length === 0) continue
    if (typeof record.source_kind !== 'string' || record.source_kind.length === 0) continue
    parsed.push({ featureCode: record.feature_code, sourceKind: record.source_kind })
  }
  return parsed
}

export function featureUnlocked(entitlements: readonly FeatureEntitlement[], featureCode: string): boolean {
  return entitlements.some((entitlement) => entitlement.featureCode === featureCode)
}

// ---- S68-4 wording rules (2026-09-12 legal consultation) ----

/**
 * Terms that break the "consideration" framing in legal documents, confirmation screens, and receipts:
 * gift/donation (対価性), deposit-like wording (出資法の預り金), and prize wording (景表法).
 * Playful labels such as 「応援」「お布施」 are allowed in UI chrome only.
 */
export const LEGAL_COPY_FORBIDDEN_TERMS = [
  '寄付', '贈与', '預ける', '預かり', '保証金', 'デポジット', 'プレゼント', '抽選', '景品'
] as const

export function legalCopyViolations(text: string): string[] {
  return LEGAL_COPY_FORBIDDEN_TERMS.filter((term) => text.includes(term))
}
