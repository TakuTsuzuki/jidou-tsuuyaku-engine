import type { EditionCredentialSettingsProps } from '../edition/types'
import type { EditionBillingGateway } from '../edition/types'
import { CommercialAccountSettings, CommercialHeaderStatus } from './account'
import { createCommercialEditionBillingGateway } from './billing'

/** P-09 marker scanned by preflight:dist for Personal commercial-code leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-commercial-edition'

/**
 * T98 Commercial surface: it intentionally has no BYOK input.
 */
export function EditionCredentialSettings(_: EditionCredentialSettingsProps): React.JSX.Element {
  return <CommercialAccountSettings />
}

export const EditionHeaderStatus = CommercialHeaderStatus
export const createEditionBillingGateway = (): EditionBillingGateway =>
  createCommercialEditionBillingGateway(() => window.cockpit)
