import type { MeetingFinalizationOutcome } from '@shared/types'

/** Renderer-safe commercial account state. Tokens never appear in this module's public DTOs. */
export interface CommercialProfile {
  accountState: 'active' | 'closing' | 'closed'
  plan: string | null
  subscriptionStatus: string | null
  nextBillingAt: string | null
}

export interface CommercialAuthState {
  signedIn: boolean
  profile: CommercialProfile | null
  credentialStatus?: 'loading' | 'available' | 'missing' | 'unavailable'
  /** Revoking seals every effect while preserving truthful sign-in until cleanup commits. */
  accountLifecycle?: 'loading' | 'active' | 'revoking' | 'signed_out'
}

export interface CommercialQuota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  remainingSen: number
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

export interface CommercialCreditExpiryFact {
  grantId: string
  expiresAt: string
  noticeWindow: 'P14D' | 'P3D'
  delivery: 'best-effort-in-app'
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
