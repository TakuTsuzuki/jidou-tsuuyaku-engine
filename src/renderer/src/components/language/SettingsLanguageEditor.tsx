import { useState } from 'react'
import { canonicalizeEnabledLanguages, type LanguageProfileDraft, type LanguageProfileV1 } from '@shared/languageProfile'
import { useLanguage } from '../../language/LanguageProvider'
import { SettingsLanguageSection } from './SettingsLanguageSection'
import { SAME_LANGUAGE_COPY } from './copy'

export function SettingsLanguageEditor(): React.JSX.Element {
  const language = useLanguage()
  const profile = language.snapshot.profile
  const [draft, setDraft] = useState<LanguageProfileDraft>({
    schemaVersion: 1,
    catalogRevision: profile.catalogRevision,
    catalogManifestSha256: profile.catalogManifestSha256,
    primaryLanguage: profile.primaryLanguage,
    enabledLanguages: profile.enabledLanguages,
    defaultMeetingLanguage: profile.defaultMeetingLanguage,
    preferredMode: profile.preferredMode,
    confirmedThroughStep: 2,
    migrationNotice: 'none',
    removedLanguageConfirmation: null
  })
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const valid =
    draft.primaryLanguage !== null &&
    draft.defaultMeetingLanguage !== null &&
    draft.preferredMode !== null &&
    draft.primaryLanguage !== draft.defaultMeetingLanguage &&
    draft.enabledLanguages.length >= 2

  async function save(): Promise<void> {
    if (!valid || pending || !draft.primaryLanguage || !draft.defaultMeetingLanguage || !draft.preferredMode) return
    setPending(true)
    setMessage(null)
    const next: LanguageProfileV1 = {
      schemaVersion: 1,
      catalogRevision: language.catalog.identity.catalogRevision,
      catalogManifestSha256: language.catalog.identity.catalogManifestSha256,
      status: 'complete',
      primaryLanguage: draft.primaryLanguage,
      enabledLanguages: canonicalizeEnabledLanguages(draft.enabledLanguages, language.catalog),
      defaultMeetingLanguage: draft.defaultMeetingLanguage,
      preferredMode: draft.preferredMode
    }
    try {
      await language.command({ kind: 'save_profile', expectedSnapshotRevision: language.snapshot.snapshotRevision, profile: next })
      setMessage('言語設定を保存しました。会議中の言語はヘッダーから変更できます。')
    } catch {
      setMessage('言語設定を保存できませんでした。入力内容は保持されています。もう一度お試しください。')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="settings-language-editor">
      <SettingsLanguageSection catalog={language.catalog} value={draft} onChange={setDraft} />
      {draft.primaryLanguage === draft.defaultMeetingLanguage && <p role="alert">{SAME_LANGUAGE_COPY}</p>}
      <p role="status" aria-live="polite">{message}</p>
      <button type="button" className="secondary" disabled={!valid || pending} onClick={() => void save()}>
        {pending ? '保存中…' : '言語設定を保存'}
      </button>
    </div>
  )
}
