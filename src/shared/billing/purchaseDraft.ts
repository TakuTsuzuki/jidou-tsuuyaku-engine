/**
 * S68-7: the purchase draft a customer composes before checkout — Boost tickets by quantity, a
 * customer-set top-up into balance, or a customer-set support amount. Pure; amounts are tax-included
 * JPY integers. The hosted checkout (platform) is the authority for the final consent (S68-6).
 */
import { decideCustomerSetAmount, decideHighAmountConfirmation, type CustomerSetAmountDecision, type CustomerSetTerm, type HighAmountConfirmation, type SupportCadence } from './flexiblePricing'

export const TICKET_QUANTITY_RANGE = { min: 1, max: 30 } as const

export type PurchaseDraft =
  | { readonly kind: 'tickets'; readonly quantity: number }
  | { readonly kind: 'top_up'; readonly amountJpy: number }
  | { readonly kind: 'support'; readonly amountJpy: number; readonly cadence: SupportCadence }

export function clampTicketQuantity(value: number): number {
  if (!Number.isFinite(value)) return TICKET_QUANTITY_RANGE.min
  return Math.min(TICKET_QUANTITY_RANGE.max, Math.max(TICKET_QUANTITY_RANGE.min, Math.round(value)))
}

export type PurchaseDraftDecision =
  | { readonly kind: 'ready'; readonly totalJpy: number; readonly confirmation: HighAmountConfirmation; readonly creditSen: number | null }
  | { readonly kind: 'free_continue' }
  | { readonly kind: 'invalid'; readonly reason: Extract<CustomerSetAmountDecision, { kind: 'invalid' }>['reason'] }

export interface PurchaseDraftContext {
  readonly ticketPriceJpy: number
  readonly ticketCreditSen: number
  /** Owner 2026-09-13: ticket sets. A quantity that matches a set is charged the set price; anything else is quantity × unit price. */
  readonly ticketBundles?: readonly { readonly tickets: number; readonly priceJpy: number }[]
  readonly topUp: CustomerSetTerm | null
  readonly topUpHighAmountJpy: number | null
  readonly support: readonly CustomerSetTerm[]
  readonly supportHighAmountJpy: number | null
}

/** One decision for the whole draft: what it costs, whether the amount is even valid, and whether a second look is due. */
export function decidePurchaseDraft(draft: PurchaseDraft, context: PurchaseDraftContext): PurchaseDraftDecision {
  if (draft.kind === 'tickets') {
    const quantity = clampTicketQuantity(draft.quantity)
    const bundle = context.ticketBundles?.find((candidate) => candidate.tickets === quantity)
    return { kind: 'ready', totalJpy: bundle ? bundle.priceJpy : quantity * context.ticketPriceJpy, confirmation: { kind: 'proceed' }, creditSen: quantity * context.ticketCreditSen }
  }
  if (draft.kind === 'top_up') {
    if (!context.topUp) return { kind: 'invalid', reason: 'invalid_term' }
    const decision = decideCustomerSetAmount(draft.amountJpy, context.topUp)
    if (decision.kind === 'invalid') return decision
    if (decision.kind === 'free_continue') return { kind: 'invalid', reason: 'below_min' }
    return { kind: 'ready', totalJpy: decision.amountJpy, confirmation: decideHighAmountConfirmation(decision.amountJpy, context.topUpHighAmountJpy), creditSen: decision.amountJpy * 100 }
  }
  const term = context.support.find((candidate) => candidate.cadence === draft.cadence)
  if (!term) return { kind: 'invalid', reason: 'invalid_term' }
  const decision = decideCustomerSetAmount(draft.amountJpy, term)
  if (decision.kind === 'invalid') return decision
  if (decision.kind === 'free_continue') return { kind: 'free_continue' }
  return { kind: 'ready', totalJpy: decision.amountJpy, confirmation: decideHighAmountConfirmation(decision.amountJpy, context.supportHighAmountJpy), creditSen: null }
}
