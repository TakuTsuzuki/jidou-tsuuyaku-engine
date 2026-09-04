/** Edition-neutral cloud transport types used by the shared composition root. */
export type CloudRelayMode = 'listen' | 'consecutive' | 'simul'

export type CloudRelayUnavailableReason =
  | 'connection_failed'
  | 'stale_token'
  | 'quota_exhausted'
  | 'forbidden'
  | 'protocol_error'
  | 'backpressure'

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
