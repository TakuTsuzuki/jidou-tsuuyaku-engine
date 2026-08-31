export interface EditionCredentialSettingsProps {
  hasOpenaiKey: boolean
  draft: string
  onDraftChange: (value: string) => void
}

import type { RefObject } from 'react'
import type { AppStatus } from '@shared/types'

export interface EditionHeaderStatusProps {
  status?: AppStatus | null
  onOpenBilling?: () => void
  billingButtonRef?: RefObject<HTMLButtonElement | null>
}

import type {
  BillingEditionResult,
  BillingState,
  ConsentDocument,
  MoneySnapshot,
  PriceSnapshot,
  PurchaseActionPresentation
} from '../billing/types'

export interface EditionBillingSnapshot {
  money: MoneySnapshot
  price: PriceSnapshot
  catalogSnapshotId: string
  purchaseAction: PurchaseActionPresentation
  legalDocuments: readonly ConsentDocument[]
  state?: BillingState
}

export interface EditionBillingGateway {
  readonly kind: 'personal' | 'commercial'
  loadSnapshot(locale: string): Promise<EditionBillingSnapshot>
  beginPurchase(): Promise<BillingEditionResult>
  reopenCheckout(): Promise<BillingEditionResult>
  recheck(): Promise<BillingState | null>
  openLegalDocument(kind: ConsentDocument['kind'], version: string): Promise<boolean>
}
