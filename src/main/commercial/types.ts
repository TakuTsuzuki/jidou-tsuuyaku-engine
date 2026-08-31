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
}

export interface CommercialQuota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  remainingSen: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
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
}

export interface CommercialAccountDeleteCancellation {
  requestId: string
  state: 'cancelled'
  sessionsRestored: false
}

export type CommercialResult<T = undefined> = { ok: true; value: T } | { ok: false; code: CommercialErrorCode }
