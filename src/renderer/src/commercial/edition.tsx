import type { EditionCredentialSettingsProps } from '../edition/types'

/** P-09 marker scanned by preflight:dist for Personal commercial-code leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-commercial-edition'

/**
 * T97 only establishes the compile-time boundary. T98 replaces this with the
 * authenticated Commercial settings surface; it intentionally has no BYOK input.
 */
export function EditionCredentialSettings(_: EditionCredentialSettingsProps): React.JSX.Element {
  return (
    <section data-edition-marker={EDITION_BUNDLE_MARKER}>
      <h4>アカウント</h4>
      <p className="settings-note">商用アカウント設定は準備中です。</p>
    </section>
  )
}
