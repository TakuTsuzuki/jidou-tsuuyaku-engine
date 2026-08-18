import type { EditionCredentialSettingsProps } from '../edition/types'
import { CommercialAccountSettings, CommercialHeaderStatus } from './account'

/** P-09 marker scanned by preflight:dist for Personal commercial-code leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-commercial-edition'

/**
 * T98 Commercial surface: it intentionally has no BYOK input.
 */
export function EditionCredentialSettings(_: EditionCredentialSettingsProps): React.JSX.Element {
  return <CommercialAccountSettings />
}

export const EditionHeaderStatus = CommercialHeaderStatus
