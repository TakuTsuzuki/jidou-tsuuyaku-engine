import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'
import { HeaderLanguageControls } from './HeaderLanguageControls'

const REVIEW_COPY = '以前の言語設定の一部を引き継げませんでした。言語を確認してください。'

export function SettingsLanguageEditor(): React.JSX.Element {
  const language = useLanguagePreferences()
  return (
    <section className="settings-language-editor" aria-labelledby="settings-language-heading">
      <h3 id="settings-language-heading">言語</h3>
      {language.snapshot.issue === 'migration_review_required' && (
        <p className="language-migration-review">{REVIEW_COPY}</p>
      )}
      {language.snapshot.hydration === 'read_error' && (
        <p className="language-settings-error" role="alert">言語設定を復元できません</p>
      )}
      <HeaderLanguageControls surface="settings" />
    </section>
  )
}
