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
}

export interface CommercialQuota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  remainingSen: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
  warnLevel: 90 | 20 | 10 | 5 | null
  computedAt: string
}

export interface CommercialCatalogProduct {
  kind: 'pack'
  priceVersion: string
  amountJpy: number
  sen: number
  currency: 'jpy'
}

export interface CommercialConsentRequirement {
  kind: 'cross_border_transfer' | 'beta_terms' | 'usage_declaration'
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

export type CommercialResult<T = undefined> = { ok: true; value: T } | { ok: false; code: CommercialErrorCode }
