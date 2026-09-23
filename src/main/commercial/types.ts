import type { MeetingFinalizationOutcome } from '@shared/types'
import type { CloudCreditExpiryFact } from '../cloudRelayContract'
import type { FeatureEntitlement } from '@shared/billing/flexiblePricing'

/** Renderer-safe commercial account state. Tokens never appear in this module's public DTOs. */
export interface CommercialProfile {
  accountState: 'active' | 'closing' | 'closed'
  plan: string | null
  subscriptionStatus: string | null
  nextBillingAt: string | null
  /** S68-3: server-owned perks (e.g. source_kind=cumulative_paid). Empty until the server publishes them. */
  featureEntitlements: readonly FeatureEntitlement[]
}

/** S37-A1: display-only identity for the account entry. No token, subject or picture URL. */
export interface CommercialAccountIdentity {
  displayName: string | null
  email: string | null
}

export interface CommercialAuthState {
  environment?: 'live' | 'staging'
  signedIn: boolean
  profile: CommercialProfile | null
  credentialStatus?: 'loading' | 'available' | 'missing' | 'unavailable'
  /** Revoking seals every effect while preserving truthful sign-in until cleanup commits. */
  accountLifecycle?: 'loading' | 'active' | 'revoking' | 'signed_out'
  /** S37-A1: present only while signed in and the token carries a name or email. */
  identity?: CommercialAccountIdentity
  /** S37-A1: the last session ended because the server stopped accepting it (not a user sign-out). */
  signInExpired?: true
  /** S37-A1: the last browser sign-in callback was rejected (cleared by the next attempt or sign-in). */
  signInFailed?: true
}

export interface CommercialQuota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  /** Available credit; settled charges are already deducted and open holds are excluded. */
  remainingSen: number
  /**
   * S38-10: sen held by open usage reservations (OpenAPI `held_sen`, additive since server 0093).
   * Settles to actual usage at meeting end; shown as pending, never as spent. 0 when an older
   * server omits it.
   */
  heldSen: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
  warnLevelByMode: {
    listen: 90 | 20 | 10 | 5 | null
    consecutive: 90 | 20 | 10 | 5 | null
    simul: 90 | 20 | 10 | 5 | null
  }
  /** Global worst-case warning; notifications only, never paired with one mode's runway. */
  warnLevel: 90 | 20 | 10 | 5 | null
  computedAt: string
  expiryFacts: CommercialCreditExpiryFact[]
}

export type CommercialCreditExpiryFact = CloudCreditExpiryFact

/**
 * OpenAPI `Quota` wire field ⇔ engine DTO mapping (S38-10 contract parity test).
 * `ignored` lists required wire fields the engine deliberately does not consume.
 */
export const COMMERCIAL_QUOTA_WIRE_FIELDS = {
  consumed: {
    entitled_now: 'entitledNow',
    blocked: 'blocked',
    balance_jpy: 'balanceJpy',
    remaining_sen: 'remainingSen',
    held_sen: 'heldSen',
    estimated_seconds_by_mode: 'estimatedSecondsByMode',
    warn_level_by_mode: 'warnLevelByMode',
    warn_level: 'warnLevel',
    computed_at: 'computedAt',
    expiry_facts: 'expiryFacts'
  },
  ignored: ['arrears_jpy', 'safe_remaining_sen_by_mode', 'rate_card_version', 'grants']
} as const satisfies {
  consumed: Record<string, keyof CommercialQuota>
  ignored: readonly string[]
}

export interface CommercialCatalogProduct {
  kind: 'pack'
  priceVersion: string
  amountJpy: number
  sen: number
  currency: 'jpy'
}

export interface CommercialConsentRequirement {
  /** Sensitive-use disclosures are part of ordinary Terms; no extra acknowledgement kinds. */
  kind: 'terms'
  docVersion: string
  docHash: string
  /**
   * 同意する文面の配信URL。**同意前に読めることが要件**(UX §12)。
   * mainがAPIと同一originであることを検証した値だけを渡す(E-h。空文字=リンクを出さない)。
   */
  documentUrl: string
  acceptedAt: string | null
}

export type CommercialErrorCode =
  | 'quota_exhausted'
  | 'insufficient_balance'
  /** 402 v2-draft (server a87ffea4): the supply side (developer-funded product) is paused. Not a customer funding problem → no purchase CTA. */
  | 'supplier_paused'
  | 'consent_required'
  | 'not_entitled'
  | 'frozen'
  | 'stale_token'
  | 'server_unavailable'
  | 'bad_request'
  | 'rate_limited'
  | 'not_found'
  | 'forbidden'
  | 'catalog_changed'
  | 'admission_token_invalid'
  | 'admission_campaign_inactive'
  | 'admission_capacity_reached'

export interface CommercialAdmissionReceipt {
  admitted: true
  idempotent: boolean
}

export interface CommercialSupportTicket {
  ticketId: string
  state: string
  intake: '24x7-bot'
  humanHours: 'Japan business weekdays 10:00-18:00 JST'
  criticalInitialResponseObjective: 'PT24H'
  /** Bot authority is deliberately empty: no refund, credit or account mutation. */
  botAuthority: []
}

export interface CommercialSupportTicketStatus {
  ticketId: string
  state: string
  severity: 'normal' | 'critical'
  createdAt: string
  humanInitialResponseDueAt: string | null
  humanHours: 'Japan business weekdays 10:00-18:00 JST'
}

export interface CommercialAccountExportReceipt {
  state: string
  inventorySha256: string
}

export interface CommercialAccountDeleteReceipt {
  requestId: string
  state: 'pending'
  cancelUntil: string
  purgeDueAt: string
  externalBlocker: string
  /**
   * The server-side deletion request is already authoritative when this is
   * present. It reports only that this Mac could not finish every local
   * meeting/relay cleanup step before signing out.
   */
  localCleanupWarning?: {
    code: 'local_cleanup_incomplete'
    meetingOutcome?: MeetingFinalizationOutcome
  }
}

export interface CommercialAccountDeleteCancellation {
  requestId: string
  state: 'cancelled'
  sessionsRestored: false
}

export type CommercialResult<T = undefined> = { ok: true; value: T } | { ok: false; code: CommercialErrorCode }
