import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
import { useEffect, useState } from 'react'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'
import { useUiLanguage } from '../../language/UiLanguageProvider'

const shownIssueRevisions = new Set<string>()

function oneTimeNoticeCopy(issue: LanguagePreferencesSnapshot['issue'], language: UiLanguage): string | null {
  const t = uiText.bind(null, language)
  switch (issue) {
    case 'migration_review_required':
      return t('以前の言語設定の一部を引き継げませんでした。言語を確認してください。', 'Some previous language settings could not be carried over. Review your meeting languages.')
    case 'v1_modified_after_rollback':
      return t('旧バージョンで言語設定が変更された可能性があります', 'A previous app version may have changed the meeting-language settings.')
    case 'none':
    case 'save_failed':
      return null
  }
}

export function LanguagePreferenceNotices(): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const { snapshot } = useLanguagePreferences()
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const copy = oneTimeNoticeCopy(snapshot.issue, uiLanguage.language)
    if (copy === null) return
    const key = `${snapshot.issue}:${snapshot.preferences.revision}`
    if (shownIssueRevisions.has(key)) return
    shownIssueRevisions.add(key)
    setNotice(copy)
  }, [snapshot.issue, snapshot.preferences.revision, uiLanguage.language])

  return (
    <div className="language-preference-notices" aria-live="polite">
      {snapshot.hydration === 'read_error' && (
        <p data-language-preferences-indicator="read-error" className="language-preference-notice error">
          {t('言語設定を復元できません', 'Could not restore meeting-language settings')}
        </p>
      )}
      {snapshot.preferences.otherLanguage === null && (
        <p className="language-preference-notice">
          {t('相手の言語を選ぶと、翻訳と通訳を利用できます。', 'Choose the other participant’s language to use translation and interpretation.')}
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
