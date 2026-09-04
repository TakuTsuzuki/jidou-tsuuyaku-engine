import type { CommercialQuota, CommercialResult } from '../types'
import type {
  QuotaState,
  TranslationFeature
} from '../../language/translationFeatureAvailability'

export type CommercialResolvedQuotaState = Exclude<QuotaState, { readonly kind: 'grace' }>

export interface PurchaseRecoveryClock {
  readonly purchaseRecoveryStartedAt: number | null
  readonly now: number
}

const PURCHASE_RECOVERY_DEADLINE_MS = 15_000

/** LF-18: Commercial-only conversion from one server quota snapshot. */
export function resolveCommercialQuotaState(
  result: CommercialResult<CommercialQuota>,
  feature: TranslationFeature,
  recovery: PurchaseRecoveryClock = { purchaseRecoveryStartedAt: null, now: 0 }
): CommercialResolvedQuotaState {
  if (recovery.purchaseRecoveryStartedAt !== null) {
    const deadlineAt = recovery.purchaseRecoveryStartedAt + PURCHASE_RECOVERY_DEADLINE_MS
    if (
      !Number.isFinite(recovery.purchaseRecoveryStartedAt) ||
      !Number.isFinite(recovery.now) ||
      recovery.now < recovery.purchaseRecoveryStartedAt ||
      recovery.now > deadlineAt
    ) {
      return { kind: 'unknown' }
    }
    return { kind: 'recovery_pending', deadlineAt }
  }
  if (!result.ok) return { kind: 'unknown' }
  const quota = result.value
  const seconds = feature === 'simultaneous'
    ? quota.estimatedSecondsByMode.simul
    : feature === 'consecutive'
      ? quota.estimatedSecondsByMode.consecutive
      : quota.estimatedSecondsByMode.listen
  const warning = feature === 'simultaneous'
    ? quota.warnLevelByMode.simul
    : feature === 'consecutive'
      ? quota.warnLevelByMode.consecutive
      : quota.warnLevelByMode.listen
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(Date.parse(quota.computedAt))) {
    return { kind: 'unknown' }
  }
  if (quota.blocked || !quota.entitledNow || seconds <= 0) return { kind: 'exhausted' }
  return warning === null ? { kind: 'available' } : { kind: 'warning' }
}
