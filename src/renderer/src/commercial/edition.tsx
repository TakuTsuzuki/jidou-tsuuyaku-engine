import type { EditionCredentialSettingsProps } from '../edition/types'
import type { EditionBillingGateway } from '../edition/types'
import { CommercialAccountSettings, CommercialHeaderStatus } from './account'
import { createCommercialEditionBillingGateway } from './billing'

/** P-09 marker scanned by preflight:dist for Personal commercial-code leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-commercial-edition'
export const EDITION_BOOST_COST_COPY = {
  ja: '契約またはプリペイドのクラウド利用枠を消費します。',
  en: 'Uses included or prepaid cloud allowance.'
}
export const SHOW_SHARED_BILLING_BADGE = false
/** Owner 2026-09-13 door A: Boost tickets are bought from the meeting screen (chip beside the Cloud switch). */
export const SHOW_TICKET_CHIP = true
export const SHOW_GENERIC_LLM_TIER_BADGE = false
export const SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE = false
export const EDITION_CLOUD_UNAVAILABLE_TITLE =
  'Commercialクラウドの接続・サインイン・利用状況を確認してください'

/**
 * T98 Commercial surface: it intentionally has no BYOK input.
 */
export function EditionCredentialSettings({ onAccountStateChanged, focusConsent }: EditionCredentialSettingsProps): React.JSX.Element {
  return <CommercialAccountSettings onAccountStateChanged={onAccountStateChanged} focusConsent={focusConsent} />
}

export const EditionHeaderStatus = CommercialHeaderStatus
/** S37-A1: sign-in lives in the sidebar foot beside the plan, never over the meeting. */
export const HAS_ACCOUNT_ENTRY = true
export { CommercialAccountEntry as EditionAccountEntry } from './AccountEntry'
export const createEditionBillingGateway = (): EditionBillingGateway =>
  createCommercialEditionBillingGateway(() => window.cockpit)

export { CommercialBillingSheet as AccountBillingSurface } from './TokenBilling'
