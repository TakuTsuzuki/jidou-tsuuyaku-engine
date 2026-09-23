import type { BillingEditionResult, MoneySnapshot } from '../billing/types'
import type { EditionBillingGateway } from '../edition/types'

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

export function createCommercialEditionBillingGateway(
  _api: () => NonNullable<typeof window.cockpit> | undefined
): EditionBillingGateway {
  return {
    kind: 'commercial',
    async loadSnapshot() {
      return { presentation: 'live_catalog', money: null, price: null, catalogSnapshotId: null, purchaseAction: null, legalDocuments: [] }
    },
    async beginPurchase() { return { kind: 'temporarily_unavailable', retryable: true } },
    async reopenCheckout() { return { kind: 'temporarily_unavailable', retryable: true } },
    async recheck() { return null },
    async openLegalDocument() { return false }
  }
}
