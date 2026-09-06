import { hasExactCommercialLaunchModes } from '@shared/commercialLaunchProfile'
export type { CommercialRunwaySnapshot } from '@shared/commercialLaunchProfile'
export const BILLING_MODES = ['listen', 'consecutive', 'simul'] as const
export type BillingMode = (typeof BILLING_MODES)[number]
export type WarnLevel = 90 | 20 | 10 | 5 | null

export type Freshness =
  | { kind: 'fresh'; computedAt: string }
  | { kind: 'stale'; computedAt: string }
  | { kind: 'unavailable'; lastValidAt?: string }

export type MoneySnapshot =
  | {
      kind: 'commercial_balance'
      /** Available credit (settled charges already deducted, open holds excluded). */
      balanceJpy: number
      /** S38-10: open reservation holds in sen; pending, never spent. 0 when the server omits it. */
      heldSen: number
      estimatedSecondsByMode: Record<BillingMode, number>
      warnLevelByMode: Record<BillingMode, WarnLevel>
      freshness: Freshness
    }
  | {
      kind: 'personal_direct_billing'
      balance: 'not_applicable'
      providerBillingLabel: string
    }

interface PackPriceFacts {
  amountJpy: number
  creditSen: number
  creditExpiresInDays: 180
  recurring: false
  taxTreatment: 'tax_included' | 'tax_excluded' | 'tax_exempt'
  estimatedSecondsByMode: Record<BillingMode, number>
  estimateComputedAt: string
}

export type PriceSnapshot =
  | ({ kind: 'commercial_pack' } & PackPriceFacts)
  | ({ kind: 'personal_reference_pack'; referenceOnly: true } & PackPriceFacts)

export interface ConsentDocument {
  kind: 'commercial_transactions' | 'terms' | 'privacy' | 'refund_policy'
  version: string
  sha256: string
}

export interface CatalogSnapshot {
  catalogSnapshotId: string
}

export type BillingEditionResult =
  | { kind: 'started'; purchaseAttemptId: string }
  | { kind: 'unsupported_in_personal' }
  | { kind: 'consent_required'; documents: readonly ConsentDocument[] }
  | { kind: 'catalog_changed'; snapshot: CatalogSnapshot }
  | { kind: 'temporarily_unavailable'; retryable: true }

export type PurchaseActionPresentation =
  | {
      kind: 'commercial_checkout'
      visualAmount: string
      accessibleAmount: string
      visibleLabel: string
      accessibleDescription: string
    }
  | {
      kind: 'personal_billing_explanation'
      visibleLabel: string
      accessibleDescription: string
    }

export type ServerPurchaseState =
  | 'checkout_ready'
  | 'payment_processing'
  | 'credited'
  | 'expired'
  | 'needs_review'

export type WatcherState =
  | 'idle'
  | 'active'
  | 'delayed'
  | 'monitoring_paused'
  | 'transport_error'

export type RelayAvailability = 'idle' | 'reconnecting' | 'ready' | 'unavailable'

export type PurchaseUiState =
  | { kind: 'idle' }
  | { kind: 'loading_snapshot' }
  | { kind: 'snapshot_unavailable' }
  | { kind: 'confirming'; snapshotId: string }
  | { kind: 'opening_checkout'; attemptId: string | null }
  | { kind: 'checkout_open'; attemptId: string }
  | { kind: 'awaiting_payment'; attemptId: string }
  | { kind: 'failed'; localSupportReference: string }
  | { kind: 'unsupported_in_personal' }

export interface BillingState {
  surface: 'closed' | 'open_summary' | 'open_recovery' | 'open_purchase'
  purchaseUi: PurchaseUiState
  activeAttemptId: string | null
  serverPurchase: ServerPurchaseState | null
  watcher: WatcherState
  relay: RelayAvailability
}

const RFC3339_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
const WARN_LEVELS = new Set<WarnLevel>([90, 20, 10, 5, null])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validInstant(value: unknown): value is string {
  return typeof value === 'string' && RFC3339_INSTANT.test(value) && Number.isFinite(Date.parse(value))
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseFreshness(value: unknown): Freshness | null {
  if (!record(value) || typeof value.kind !== 'string') return null
  if (value.kind === 'fresh' || value.kind === 'stale') {
    return validInstant(value.computedAt) ? { kind: value.kind, computedAt: value.computedAt } : null
  }
  if (value.kind !== 'unavailable') return null
  if (value.lastValidAt === undefined) return { kind: 'unavailable' }
  return validInstant(value.lastValidAt) ? { kind: 'unavailable', lastValidAt: value.lastValidAt } : null
}

function parseModeNumbers(value: unknown): Record<BillingMode, number> | null {
  if (!record(value) || !hasExactCommercialLaunchModes(value)) return null
  if (!BILLING_MODES.every((mode) => nonNegativeInteger(value[mode]))) return null
  return {
    listen: value.listen as number,
    consecutive: value.consecutive as number,
    simul: value.simul as number
  }
}

function parseModeWarnings(value: unknown): Record<BillingMode, WarnLevel> | null {
  if (!record(value) || !hasExactCommercialLaunchModes(value) || !BILLING_MODES.every((mode) => WARN_LEVELS.has(value[mode] as WarnLevel))) return null
  return {
    listen: value.listen as WarnLevel,
    consecutive: value.consecutive as WarnLevel,
    simul: value.simul as WarnLevel
  }
}

/** Unknown/invalid data is rejected; missing numeric fields are never coerced to zero. */
export function parseMoneySnapshot(value: unknown): MoneySnapshot | null {
  if (!record(value)) return null
  if (value.kind === 'personal_direct_billing') {
    return value.balance === 'not_applicable' &&
      typeof value.providerBillingLabel === 'string' &&
      value.providerBillingLabel.trim().length > 0
      ? {
          kind: 'personal_direct_billing',
          balance: 'not_applicable',
          providerBillingLabel: value.providerBillingLabel
        }
      : null
  }
  if (value.kind !== 'commercial_balance' || !nonNegativeInteger(value.balanceJpy)) return null
  // Older servers (and Personal/BYOK, which never sees it) omit held_sen: absent means no holds.
  // A present but invalid value is the same money-field class as balanceJpy and rejects the snapshot.
  if (value.heldSen !== undefined && !nonNegativeInteger(value.heldSen)) return null
  const heldSen = value.heldSen === undefined ? 0 : value.heldSen
  const estimatedSecondsByMode = parseModeNumbers(value.estimatedSecondsByMode)
  const warnLevelByMode = parseModeWarnings(value.warnLevelByMode)
  const freshness = parseFreshness(value.freshness)
  if (!estimatedSecondsByMode || !warnLevelByMode || !freshness) return null
  return {
    kind: 'commercial_balance',
    balanceJpy: value.balanceJpy,
    heldSen,
    estimatedSecondsByMode,
    warnLevelByMode,
    freshness
  }
}
