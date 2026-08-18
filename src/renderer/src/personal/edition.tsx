import type { EditionCredentialSettingsProps } from '../edition/types'

/** P-09 marker scanned by preflight:dist for Commercial BYOK UI leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-personal-byok-settings'

export function EditionCredentialSettings({
  hasOpenaiKey,
  draft,
  onDraftChange
}: EditionCredentialSettingsProps): React.JSX.Element {
  return (
    <section data-edition-marker={EDITION_BUNDLE_MARKER}>
      <h4 id="settings-apiKey">APIキー</h4>
      <label className="settings-row">
        <span>
          OpenAI
          <small>リアルタイム通訳と高品質翻訳に使用。未設定なら端末内AIへ自動フォールバック</small>
        </span>
        <input
          type="password"
          value={draft}
          placeholder={hasOpenaiKey ? '設定済み(変更する場合のみ入力)' : '未設定'}
          autoComplete="off"
          onChange={(event) => onDraftChange(event.target.value)}
        />
      </label>
    </section>
  )
}

/** P-09: shared HeaderBar keeps a compile-time edition boundary. */
export function EditionHeaderStatus(): null {
  return null
}
