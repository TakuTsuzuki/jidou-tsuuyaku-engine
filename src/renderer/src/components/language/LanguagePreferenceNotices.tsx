import { useEffect, useState } from 'react'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'

const shownMigrationRevisions = new Set<number>()

export function LanguagePreferenceNotices(): React.JSX.Element {
  const { snapshot } = useLanguagePreferences()
  const [showMigration, setShowMigration] = useState(false)

  useEffect(() => {
    if (snapshot.issue !== 'migration_review_required') return
    const revision = snapshot.preferences.revision
    if (shownMigrationRevisions.has(revision)) return
    shownMigrationRevisions.add(revision)
    setShowMigration(true)
  }, [snapshot.issue, snapshot.preferences.revision])

  return (
    <div className="language-preference-notices" aria-live="polite">
      {snapshot.hydration === 'read_error' && (
        <p data-language-preferences-indicator="read-error" className="language-preference-notice error">
          言語設定を復元できません
        </p>
      )}
      {snapshot.preferences.otherLanguage === null && (
        <p className="language-preference-notice">
          相手の言語を選ぶと、翻訳と通訳を利用できます。
        </p>
      )}
      {showMigration && (
        <p className="language-preference-notice review">
          以前の言語設定の一部を引き継げませんでした。言語を確認してください。
        </p>
      )}
    </div>
  )
}
