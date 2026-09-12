import type { BoostEntry } from '@shared/processingState'
import type { CommercialConsentRequirement, CommercialErrorCode } from './types'

export function boostEntryFromCommercialError(code: CommercialErrorCode): BoostEntry {
  switch (code) {
    case 'stale_token':
      return { kind: 'action_required', action: 'login' }
    case 'consent_required':
      return { kind: 'action_required', action: 'accept_consent' }
    case 'quota_exhausted':
    case 'insufficient_balance':
    case 'not_entitled':
      return { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }
    case 'forbidden':
    case 'frozen':
      return { kind: 'action_required', action: 'contact_support' }
    case 'server_unavailable':
    case 'rate_limited':
    case 'supplier_paused':
      return { kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' }
    default:
      return { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }
  }
}

export function boostEntryFromConsents(
  requirements: readonly CommercialConsentRequirement[]
): BoostEntry | null {
  return requirements.some((requirement) => requirement.acceptedAt === null)
    ? { kind: 'action_required', action: 'accept_consent' }
    : null
}
