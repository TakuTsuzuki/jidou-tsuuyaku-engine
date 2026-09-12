import { createCommercialPurchaseAction } from '../billing/format'
import {
  initialBillingState,
  purchaseStatusEventFromWire,
  reduceBillingState
} from '../billing/reducer'
import type { BillingEditionResult, BillingState, MoneySnapshot, PriceSnapshot } from '../billing/types'
import type { EditionBillingGateway, EditionBillingSnapshot } from '../edition/types'
import { COMMERCIAL_PRIMARY_PACK } from '@shared/commercialLaunchProfile'
import { CURRENT_COMMERCIAL_PRICING_PREVIEW } from '@shared/commercialPricingPreview'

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
  const event = purchaseStatusEventFromWire(value)
  if (!event) return null
  return reduceBillingState(initialBillingState(), event).state
}

export function createCommercialEditionBillingGateway(
  api: () => CockpitBillingApi | undefined
): EditionBillingGateway {
  let catalogSnapshotId: string | null = null
  const designPreview = !(CURRENT_COMMERCIAL_PRICING_PREVIEW?.liveSaleAllowed ?? false)
  return {
    kind: 'commercial',
    async loadSnapshot(locale) {
      // The owner-approved subscription + prepaid sheet is a first-class,
      // effect-free runtime state while live sale is disabled. It must not
      // fabricate the obsolete ¥1,000 pack or call auth/catalog/status APIs.
      if (designPreview) {
        catalogSnapshotId = null
        return {
          presentation: 'design_preview',
          money: null,
          price: null,
          catalogSnapshotId: null,
          purchaseAction: null,
          legalDocuments: []
        }
      }
      const parity = await api()?.billingParityFixture()
      if (typeof parity === 'object' && parity !== null &&
        (parity as { catalogSnapshotId?: unknown }).catalogSnapshotId === 'catalog_e2e_read_only') {
        const fixture = parity as {
          amountJpy: number
          balanceJpy: number
          heldSen?: number
          computedAt: string
          estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>
          warnLevelByMode: Record<'listen' | 'consecutive' | 'simul', 90 | 20 | 10 | 5 | null>
          warnLevel: 90 | 20 | 10 | 5 | null
          catalogSnapshotId: string
          legalDocuments: EditionBillingSnapshot['legalDocuments']
        }
        catalogSnapshotId = fixture.catalogSnapshotId
        return {
          presentation: 'design_preview',
          money: {
            kind: 'commercial_balance',
            balanceJpy: fixture.balanceJpy,
            heldSen: fixture.heldSen ?? 0,
            estimatedSecondsByMode: fixture.estimatedSecondsByMode,
            warnLevelByMode: fixture.warnLevelByMode,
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
        heldSen: number
        estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>
        warnLevelByMode: Record<'listen' | 'consecutive' | 'simul', 90 | 20 | 10 | 5 | null>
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
        catalog.value.product.amountJpy !== COMMERCIAL_PRIMARY_PACK.amountJpy ||
        catalog.value.product.creditSen !== COMMERCIAL_PRIMARY_PACK.creditSen ||
        catalog.value.product.creditExpiresInDays !== COMMERCIAL_PRIMARY_PACK.creditExpiresInDays ||
        catalog.value.product.recurring !== false) throw new Error('invalid_billing_snapshot')
      catalogSnapshotId = catalog.value.catalogSnapshotId
      return {
        presentation: 'live_catalog',
        money: {
          kind: 'commercial_balance',
          balanceJpy: quota.value.balanceJpy,
          heldSen: quota.value.heldSen,
          estimatedSecondsByMode: quota.value.estimatedSecondsByMode,
          warnLevelByMode: quota.value.warnLevelByMode,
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
      if (designPreview) return null
      return billingState(await api()?.commercialBillingRecheck())
    },
    async reopenCheckout() {
      if (designPreview) return { kind: 'temporarily_unavailable', retryable: true }
      const value = await api()?.commercialBillingReopen()
      if (typeof value !== 'object' || value === null || !('kind' in value)) {
        return { kind: 'temporarily_unavailable', retryable: true }
      }
      return value as BillingEditionResult
    },
    async openLegalDocument(kind, version) {
      if (designPreview) return false
      return await api()?.commercialBillingOpenLegal(kind, version) ?? false
    }
  }
}
