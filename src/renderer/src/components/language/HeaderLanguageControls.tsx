import { useEffect, useId, useState } from 'react'
import {
  isKnownLanguageId,
  type LanguageCatalog,
  type LanguageMode,
  type LanguagePair,
  type LanguageProfileV1
} from '@shared/languageProfile'
import { HEADER_LANGUAGE_CHANGE_ERROR_COPY } from './copy'

interface Selection extends LanguagePair {
  readonly mode: LanguageMode
}

export function HeaderLanguageControls({
  catalog,
  profile,
  languageIds,
  current,
  pending,
  statusMessage,
  expectedSnapshotRevision,
  onApply
}: {
  catalog: LanguageCatalog
  profile: LanguageProfileV1
  languageIds?: readonly LanguageProfileV1['enabledLanguages'][number][]
  current: Selection
  pending: Selection | null
  statusMessage?: string | null
  expectedSnapshotRevision: number
  onApply: (command: Selection & { readonly expectedSnapshotRevision: number }) => Promise<void> | void
}): React.JSX.Element {
  const [displayed, setDisplayed] = useState<Selection>(pending ?? current)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()
  const labels = new Map(catalog.listed.map((language) => [language.id, language.labelJa]))
  const choices = languageIds ?? profile.enabledLanguages
  const busy = applying || pending !== null

  useEffect(() => {
    if (pending) {
      setDisplayed(pending)
      return
    }
    if (!applying) setDisplayed(current)
  }, [
    applying,
    current.meetingLanguage,
    current.mode,
    current.myLanguage,
    pending?.meetingLanguage,
    pending?.mode,
    pending?.myLanguage
  ])

  async function changePair(field: 'meetingLanguage' | 'myLanguage', rawValue: string): Promise<void> {
    if (busy || !isKnownLanguageId(rawValue)) return
    const next: Selection = {
      myLanguage: field === 'myLanguage' ? rawValue : displayed.myLanguage,
      meetingLanguage: field === 'meetingLanguage' ? rawValue : displayed.meetingLanguage,
      mode: current.mode
    }
    if (next.myLanguage === next.meetingLanguage) return

    setDisplayed(next)
    setApplying(true)
    setError(null)
    try {
      await onApply({ ...next, expectedSnapshotRevision })
    } catch {
      setDisplayed(current)
      setError(HEADER_LANGUAGE_CHANGE_ERROR_COPY)
    } finally {
      setApplying(false)
    }
  }

  return (
    <div
      data-language-shared-root="header"
      className="language-header-controls"
      aria-busy={busy || undefined}
    >
      <label className="language-header-field">
        <span>相手の言語</span>
        <select
          value={displayed.meetingLanguage}
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => void changePair('meetingLanguage', event.target.value)}
        >
          {choices.map((id) => (
            <option key={id} value={id} disabled={id === displayed.myLanguage}>
              {labels.get(id) ?? id}
            </option>
          ))}
        </select>
      </label>
      <label className="language-header-field">
        <span>自分の言語</span>
        <select
          value={displayed.myLanguage}
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => void changePair('myLanguage', event.target.value)}
        >
          {choices.map((id) => (
            <option key={id} value={id} disabled={id === displayed.meetingLanguage}>
              {labels.get(id) ?? id}
            </option>
          ))}
        </select>
      </label>
      {error && <p id={errorId} className="language-runtime-error" role="alert">{error}</p>}
      {statusMessage && <p className="language-runtime-status" role="status" aria-live="polite">{statusMessage}</p>}
    </div>
  )
}
