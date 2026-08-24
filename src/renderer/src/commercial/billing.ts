import { createCommercialPurchaseAction } from '../billing/format'
import { initialBillingState } from '../billing/reducer'
import type { BillingEditionResult, BillingState, MoneySnapshot, PriceSnapshot } from '../billing/types'
import type { EditionBillingGateway, EditionBillingSnapshot } from '../edition/types'

export interface CommercialBillingPort {
  loadSnapshot(): Promise<MoneySnapshot>
  beginPurchase(): Promise<BillingEditionResult>
  reopenCheckout?(): Promise<BillingEditionResult>
}

/** Keeps the shared renderer component dependent on an injected, edition-owned port. */
export function createCommercialBillingGateway(port: CommercialBillingPort): CommercialBillingPort {
  return {
    loadSnapshot: () => port.loadSnapshot(),
    beginPurchase: () => port.beginPurchase(),
    reopenCheckout: () => port.reopenCheckout?.() ?? Promise.resolve({ kind: 'temporarily_unavailable', retryable: true })
  }
}

type CockpitBillingApi = NonNullable<typeof window.cockpit>

function result<T>(value: unknown): { ok: true; value: T } | { ok: false } {
  if (typeof value !== 'object' || value === null) return { ok: false }
  const candidate = value as { ok?: unknown; value?: unknown }
  return candidate.ok === true ? { ok: true, value: candidate.value as T } : { ok: false }
}

function billingState(value: unknown): BillingState | null {
  if (typeof value !== 'object' || value === null) return null
  const state = value as {
    purchaseAttemptId?: unknown
    state?: unknown
    watcher?: unknown
    localSupportReference?: unknown
    supportReference?: unknown
  }
  const purchaseAttemptId = typeof state.purchaseAttemptId === 'string' ? state.purchaseAttemptId : null
  const watcher = ['idle', 'active', 'delayed', 'monitoring_paused', 'transport_error'].includes(String(state.watcher))
    ? state.watcher as BillingState['watcher']
    : 'transport_error'
  const serverPurchase = ['checkout_ready', 'payment_processing', 'credited', 'expired', 'needs_review'].includes(String(state.state))
    ? state.state as BillingState['serverPurchase']
    : null
  const support = typeof state.supportReference === 'string'
    ? state.supportReference
    : typeof state.localSupportReference === 'string'
      ? state.localSupportReference
      : 'loc_unavailable'
  return {
    ...initialBillingState(),
    surface: 'open_summary',
    activeAttemptId: purchaseAttemptId,
    serverPurchase,
    watcher,
    purchaseUi: watcher === 'transport_error'
      ? { kind: 'failed', localSupportReference: support }
      : purchaseAttemptId
        ? { kind: 'awaiting_payment', attemptId: purchaseAttemptId }
        : { kind: 'idle' }
  }
}

export function createCommercialEditionBillingGateway(
  api: () => CockpitBillingApi | undefined
): EditionBillingGateway {
  let catalogSnapshotId: string | null = null
  return {
    kind: 'commercial',
    async loadSnapshot(locale) {
      const parity = await api()?.billingParityFixture()
      if (typeof parity === 'object' && parity !== null &&
        (parity as { catalogSnapshotId?: unknown }).catalogSnapshotId === 'catalog_e2e_read_only') {
        const fixture = parity as {
          amountJpy: number
          balanceJpy: number
          computedAt: string
          estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>
          warnLevel: 90 | 20 | 10 | 5 | null
          catalogSnapshotId: string
          legalDocuments: EditionBillingSnapshot['legalDocuments']
        }
        catalogSnapshotId = fixture.catalogSnapshotId
        return {
          money: {
            kind: 'commercial_balance',
            balanceJpy: fixture.balanceJpy,
            estimatedSecondsByMode: fixture.estimatedSecondsByMode,
            warnLevelByMode: {
              listen: fixture.warnLevel, consecutive: fixture.warnLevel, simul: fixture.warnLevel
            },
            freshness: { kind: 'fresh', computedAt: fixture.computedAt }
          },
          purchaseAction: createCommercialPurchaseAction(fixture.amountJpy, locale),
          legalDocuments: fixture.legalDocuments,
          price: {
            kind: 'commercial_pack', amountJpy: fixture.amountJpy, creditSen: 100_000,
            creditExpiresInDays: 180, recurring: false, taxTreatment: 'tax_included',
            estimatedSecondsByMode: fixture.estimatedSecondsByMode,
            estimateComputedAt: fixture.computedAt
          } satisfies PriceSnapshot,
          catalogSnapshotId: fixture.catalogSnapshotId
        }
      }
      const [quotaResponse, catalogResponse, purchaseResponse] = await Promise.all([
        api()?.commercialQuota(), api()?.commercialBillingCatalog(), api()?.commercialBillingStatus()
      ])
      const quota = result<{
        balanceJpy: number
        estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>
        warnLevel: 90 | 20 | 10 | 5 | null
        computedAt: string
      }>(quotaResponse)
      const catalog = result<{
        catalogSnapshotId: string
        product: {
          amountJpy: number; creditSen: number; creditExpiresInDays: 180; recurring: false;
          taxTreatment: 'tax_included' | 'tax_excluded' | 'tax_exempt'; estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>;
          estimateComputedAt: string
        }
        legalDocuments: EditionBillingSnapshot['legalDocuments']
      }>(catalogResponse)
      if (!quota.ok || !catalog.ok || !Number.isSafeInteger(quota.value.balanceJpy) ||
        !Number.isSafeInteger(catalog.value.product.amountJpy)) throw new Error('invalid_billing_snapshot')
      catalogSnapshotId = catalog.value.catalogSnapshotId
      const warning = quota.value.warnLevel
      return {
        money: {
          kind: 'commercial_balance',
          balanceJpy: quota.value.balanceJpy,
          estimatedSecondsByMode: quota.value.estimatedSecondsByMode,
          warnLevelByMode: { listen: warning, consecutive: warning, simul: warning },
          freshness: { kind: 'fresh', computedAt: quota.value.computedAt }
        },
        purchaseAction: createCommercialPurchaseAction(catalog.value.product.amountJpy, locale),
        price: { kind: 'commercial_pack', ...catalog.value.product },
        catalogSnapshotId: catalog.value.catalogSnapshotId,
        legalDocuments: catalog.value.legalDocuments,
        state: billingState(purchaseResponse) ?? undefined
      }
    },
    async beginPurchase() {
      if (!catalogSnapshotId) return { kind: 'temporarily_unavailable', retryable: true }
      const value = await api()?.commercialBillingConfirm(catalogSnapshotId)
      if (typeof value !== 'object' || value === null || !('kind' in value)) {
        return { kind: 'temporarily_unavailable', retryable: true }
      }
      return value as BillingEditionResult
    },
    async recheck() {
      return billingState(await api()?.commercialBillingRecheck())
    },
    async reopenCheckout() {
      const value = await api()?.commercialBillingReopen()
      if (typeof value !== 'object' || value === null || !('kind' in value)) {
        return { kind: 'temporarily_unavailable', retryable: true }
      }
      return value as BillingEditionResult
    },
    async openLegalDocument(kind, version) {
      return await api()?.commercialBillingOpenLegal(kind, version) ?? false
    }
  }
}
