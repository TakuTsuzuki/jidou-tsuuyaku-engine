/** S37-A1: the account entry beside the plan label (Commercial only; Personal renders nothing). */
export interface EditionAccountEntryProps {
  /** Plan label owned by the pricing model, shown as the entry's second line. */
  planLabel: string
  planBeta: boolean
  /** Cloud needed an account: each new id opens the entry's popover with that reason. */
  signInRequest: number | null
  /** Reports how the pending Cloud request ended; the caller owns resuming or dropping its intent. */
  onSignInRequestSettled: (outcome: 'signed_in' | 'dismissed') => void
  /** Signing out stops the meeting, so the entry asks once while one is running. */
  meetingActive: boolean
  onOpenAccountSettings: () => void
  onOpenPlans: () => void
}

export interface EditionCredentialSettingsProps {
  hasOpenaiKey: boolean
  draft: string
  onDraftChange: (value: string) => void
  onSaveCredential: () => void
  onClearCredential: () => void
  savingCredential: boolean
  /** Re-check a pending Boost intent after an account prerequisite changes. */
  onAccountStateChanged?: () => void
  focusConsent?: boolean
}

import type { RefObject } from 'react'
import type { AppStatus } from '@shared/types'
import type { QuotaBadgePresentation } from '../billing/format'
import type { BillingMode } from '../billing/types'

export interface EditionHeaderStatusProps {
  status?: AppStatus | null
  onOpenBilling?: () => void
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  billingBadge?: QuotaBadgePresentation
  /** Remaining-time projection follows the feature currently consuming credit. */
  billingMode?: BillingMode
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
  presentation: 'design_preview' | 'live_catalog' | 'personal_reference'
  money: MoneySnapshot | null
  price: PriceSnapshot | null
  catalogSnapshotId: string | null
  purchaseAction: PurchaseActionPresentation | null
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
