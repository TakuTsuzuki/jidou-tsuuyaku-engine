import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import { isDeepStrictEqual } from 'node:util'
import { parseMoneySnapshot, type MoneySnapshot } from '../../../renderer/src/billing/types'

export type CommercialBillingEvent =
  | { type: 'purchase_status'; purchase: unknown }
  | { type: 'money_snapshot'; money: MoneySnapshot }

export interface CommercialBillingEventPublisher {
  publish(event: CommercialBillingEvent): boolean
}

/** M-3: each event class publishes only a deep change from its last delivered snapshot. */
export function createCommercialBillingEventPublisher(
  sink: (event: CommercialBillingEvent) => void
): CommercialBillingEventPublisher {
  const previous = new Map<CommercialBillingEvent['type'], CommercialBillingEvent>()
  return {
    publish(event): boolean {
      const last = previous.get(event.type)
      if (last && isDeepStrictEqual(last, event)) return false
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
  const warning = quota.warnLevel
  return parseMoneySnapshot({
    kind: 'commercial_balance',
    balanceJpy: quota.balanceJpy,
    estimatedSecondsByMode: quota.estimatedSecondsByMode,
    warnLevelByMode: { listen: warning, consecutive: warning, simul: warning },
    freshness: { kind: 'fresh', computedAt: quota.computedAt }
  })
}
