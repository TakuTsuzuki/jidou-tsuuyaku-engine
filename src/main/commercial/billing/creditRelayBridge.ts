import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import { isDeepStrictEqual } from 'node:util'
import { parseMoneySnapshot, type MoneySnapshot } from '../../../renderer/src/billing/types'

export type CommercialBillingEvent =
  | { type: 'purchase_status'; purchase: unknown }
  | { type: 'money_snapshot'; money: MoneySnapshot }
  | { type: 'token_billing'; snapshot: import('@shared/billing/tokenBilling').TokenBillingSnapshot }
    | { type: 'account_invalidated' }

export interface CommercialBillingEventPublisher {
  publish(event: CommercialBillingEvent): boolean
}

/**
 * M-3: each event class publishes only a deep change from its last delivered snapshot.
 * The server stamps every quota response with a fresh computed_at (clock_timestamp),
 * so freshness timestamps are excluded from the comparison — otherwise no two
 * production snapshots would ever compare equal and the dedupe would never fire.
 */
function comparable(event: CommercialBillingEvent): unknown {
  if (event.type === 'token_billing') return { ...event, snapshot: { ...event.snapshot, balance: event.snapshot.balance ? { ...event.snapshot.balance, as_of: '' } : null } }
  if (event.type !== 'money_snapshot' || !('freshness' in event.money)) return event
  const freshness = { ...(event.money.freshness as Record<string, unknown>) }
  delete freshness.computedAt
  return { ...event, money: { ...event.money, freshness } }
}

export function createCommercialBillingEventPublisher(
  sink: (event: CommercialBillingEvent) => void
): CommercialBillingEventPublisher {
  const previous = new Map<CommercialBillingEvent['type'], CommercialBillingEvent>()
  return {
    publish(event): boolean {
      // Logout is an authority revocation, not a snapshot optimization. It must
      // reach every mounted renderer immediately on every successful logout.
      if (event.type === 'account_invalidated') {
        previous.clear()
        sink(event)
        return true
      }
      const last = previous.get(event.type)
      if (last && isDeepStrictEqual(comparable(last), comparable(event))) return false
      previous.set(event.type, structuredClone(event))
      sink(event)
      return true
    }
  }
}

export interface CreditedRelayWakePort {
  refreshQuota(): Promise<MoneySnapshot>
  publishMoneySnapshot?(snapshot: MoneySnapshot): void
  currentCloudAttempt(): RelayCloudAttemptEpoch | null
  wakeQuotaRecovery(attempt: RelayCloudAttemptEpoch | null): Promise<boolean>
}

/** S39-7: refresh money first, then consume one finalized controller snapshot for this wake. */
export async function wakeRelayAfterCredited(port: CreditedRelayWakePort): Promise<boolean> {
  const money = await port.refreshQuota()
  port.publishMoneySnapshot?.(money)
  const attempt = port.currentCloudAttempt()
  return port.wakeQuotaRecovery(attempt)
}

export function commercialQuotaMoneySnapshot(result: unknown): MoneySnapshot | null {
  if (typeof result !== 'object' || result === null || (result as { ok?: unknown }).ok !== true) return null
  const value = (result as { value?: unknown }).value
  if (typeof value !== 'object' || value === null) return null
  const quota = value as Record<string, unknown>
  return parseMoneySnapshot({
    kind: 'commercial_balance',
    balanceJpy: quota.balanceJpy,
    heldSen: quota.heldSen,
    estimatedSecondsByMode: quota.estimatedSecondsByMode,
    warnLevelByMode: quota.warnLevelByMode,
    freshness: { kind: 'fresh', computedAt: quota.computedAt }
  })
}
