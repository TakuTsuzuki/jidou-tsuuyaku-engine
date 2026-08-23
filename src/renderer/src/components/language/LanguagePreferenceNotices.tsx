import { useEffect, useState } from 'react'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'

const shownIssueRevisions = new Set<string>()

function oneTimeNoticeCopy(issue: LanguagePreferencesSnapshot['issue']): string | null {
  switch (issue) {
    case 'migration_review_required':
      return '以前の言語設定の一部を引き継げませんでした。言語を確認してください。'
    case 'v1_modified_after_rollback':
      return '旧バージョンで言語設定が変更された可能性があります'
    case 'none':
    case 'save_failed':
      return null
  }
}

export function LanguagePreferenceNotices(): React.JSX.Element {
  const { snapshot } = useLanguagePreferences()
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const copy = oneTimeNoticeCopy(snapshot.issue)
    if (copy === null) return
    const key = `${snapshot.issue}:${snapshot.preferences.revision}`
    if (shownIssueRevisions.has(key)) return
    shownIssueRevisions.add(key)
    setNotice(copy)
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
      {notice && (
        <p className="language-preference-notice review">
          {notice}
        </p>
      )}
    </div>
  )
}
