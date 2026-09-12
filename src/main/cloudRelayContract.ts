import type { BoostDegradedReason } from '../shared/processingState'

/** Edition-neutral cloud transport types used by the shared composition root. */
export type CloudRelayMode = 'listen' | 'consecutive' | 'simul'

export type CloudRelayUnavailableReason =
  | 'connection_failed'
  | 'stale_token'
  | 'quota_exhausted'
  | 'forbidden'
  /** S67-2: session start refused until the user accepts the current terms (after_user_action). */
  | 'consent_required'
  | 'protocol_error'
  | 'backpressure'
  /** S66-3 AsyncAPI `degraded`: the server cannot extend the forwarding reservation. */
  | 'cost_ceiling'
  | 'exposure_gate'
  | 'reserve_failed'

/**
 * S66-3: the one relay→Boost blocker mapping (CORE-0: every relay stop reason goes through here).
 * `exposure_gate` is the platform's own exposure limit, the same customer-facing fact as the cost
 * ceiling, so it folds into `cost_ceiling` rather than growing the closed union.
 */
export function boostDegradedReasonForRelay(reason: CloudRelayUnavailableReason | string): BoostDegradedReason {
  switch (reason) {
    case 'quota_exhausted': return 'quota_exhausted'
    case 'forbidden': return 'account_blocked'
    case 'consent_required': return 'consent_required'
    case 'connection_failed':
    case 'stale_token': return 'connection_failed'
    case 'cost_ceiling':
    case 'exposure_gate': return 'cost_ceiling'
    case 'reserve_failed': return 'reserve_failed'
    default: return 'service_unavailable'
  }
}

export interface CloudRelayAvailabilityState {
  configured: boolean
  available: boolean
  reason: CloudRelayUnavailableReason | null
}

export interface CloudCreditExpiryFact {
  grantId: string
  expiresAt: string
  noticeWindow: 'P14D' | 'P3D'
  delivery: 'best-effort-in-app'
}
