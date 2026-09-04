import { useEffect, useId, useState } from 'react'
import {
  CORE_LANGUAGE_METADATA,
  isCoreLanguageId,
  type CoreLanguageId
} from '@shared/coreLanguages'
import { changeSelfLanguage, type LanguagePair } from '@shared/languagePreferences'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'
import { HEADER_LANGUAGE_CHANGE_ERROR_COPY } from './copy'
import { useUiLanguage } from '../../language/UiLanguageProvider'

function choices(
  selectable: readonly CoreLanguageId[],
  current: CoreLanguageId | null
): readonly CoreLanguageId[] {
  return current !== null && !selectable.includes(current)
    ? [...selectable, current]
    : selectable
}

function optionLabel(id: CoreLanguageId, unavailable: boolean, english: boolean): string {
  const metadata = CORE_LANGUAGE_METADATA[id]
  return unavailable
    ? `${english ? metadata.endonym : `${metadata.labelJa} / ${metadata.endonym}`} (${english ? 'currently unavailable' : '現在利用できません'})`
    : metadata.endonym
}

export function HeaderLanguageControls({
  surface = 'header'
}: {
  surface?: 'header' | 'settings'
} = {}): React.JSX.Element {
  const language = useLanguagePreferences()
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const snapshot = language.snapshot
  const current = snapshot.preferences
  const [displayed, setDisplayed] = useState<LanguagePair>({
    selfLanguage: current.selfLanguage,
    otherLanguage: current.otherLanguage
  })
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()
  const busy = applying || snapshot.pending

  useEffect(() => {
    if (applying) return
    setDisplayed({
      selfLanguage: current.selfLanguage,
      otherLanguage: current.otherLanguage
    })
  }, [applying, current.otherLanguage, current.revision, current.selfLanguage])

  async function change(field: 'selfLanguage' | 'otherLanguage', raw: string): Promise<void> {
    if (busy) return
    const before: LanguagePair = {
      selfLanguage: current.selfLanguage,
      otherLanguage: current.otherLanguage
    }
    let optimistic: LanguagePair
    let command
    if (field === 'selfLanguage') {
      const changed = changeSelfLanguage(before, raw, snapshot.selectableLanguages)
      if (!changed.ok || !changed.changed) return
      optimistic = changed.pair
      command = {
        kind: 'set_self_language' as const,
        selfLanguage: changed.pair.selfLanguage,
        expectedRevision: current.revision
      }
    } else {
      const nextOther = raw === '' ? null : isCoreLanguageId(raw) ? raw : undefined
      // S46: 相手の言語=自分の言語(議事録モード)は正当な選択として通す
      if (nextOther === undefined || nextOther === current.otherLanguage) return
      if (nextOther !== null && !snapshot.selectableLanguages.includes(nextOther)) return
      optimistic = { selfLanguage: current.selfLanguage, otherLanguage: nextOther }
      command = {
        kind: 'set_pair' as const,
        selfLanguage: current.selfLanguage,
        otherLanguage: nextOther,
        expectedRevision: current.revision
      }
    }

    setDisplayed(optimistic)
    setApplying(true)
    setError(null)
    const result = await language.command(command)
    if (result.ok) {
      setDisplayed({
        selfLanguage: result.snapshot.preferences.selfLanguage,
        otherLanguage: result.snapshot.preferences.otherLanguage
      })
    } else {
      setDisplayed(before)
      setError(HEADER_LANGUAGE_CHANGE_ERROR_COPY)
    }
    setApplying(false)
  }

  const selfOptions = choices(snapshot.selectableLanguages, displayed.selfLanguage)
  // S46: 相手の言語=自分の言語(議事録モード)は正当。選択肢から自分の言語を除外しない
  const otherOptions = choices(snapshot.selectableLanguages, displayed.otherLanguage)
  const fields = {
    self: (
      <label className="language-header-field" key="self">
        <span>{t('自分の言語', 'My language')}</span>
        <select
          aria-label={t('自分の言語', 'My language')}
          value={displayed.selfLanguage}
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => void change('selfLanguage', event.target.value)}
        >
          {selfOptions.map((id) => (
            <option key={id} value={id}>
              {optionLabel(id, !snapshot.selectableLanguages.includes(id), uiLanguage.language === 'en')}
            </option>
          ))}
        </select>
        {surface === 'settings' && (
          <span className="language-endonym">
            <bdi lang={displayed.selfLanguage} dir="auto">{CORE_LANGUAGE_METADATA[displayed.selfLanguage].endonym}</bdi>
          </span>
        )}
      </label>
    ),
    other: (
      <label className="language-header-field" key="other">
        <span>{surface === 'settings' ? t('会議で使う相手の言語', 'Other participant’s language') : t('相手の言語', 'Other language')}</span>
        <select
          aria-label={surface === 'settings' ? t('会議で使う相手の言語', 'Other participant’s language') : t('相手の言語', 'Other language')}
          value={displayed.otherLanguage ?? ''}
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => void change('otherLanguage', event.target.value)}
        >
          <option value="">{t('選択してください', 'Choose a language')}</option>
          {otherOptions.map((id) => (
            <option key={id} value={id}>
              {optionLabel(id, !snapshot.selectableLanguages.includes(id), uiLanguage.language === 'en')}
            </option>
          ))}
        </select>
        {surface === 'settings' && displayed.otherLanguage !== null && (
          <span className="language-endonym">
            <bdi lang={displayed.otherLanguage} dir="auto">{CORE_LANGUAGE_METADATA[displayed.otherLanguage].endonym}</bdi>
          </span>
        )}
      </label>
    )
  }

  return (
    <div
      data-language-shared-root={surface}
      className={`language-header-controls language-pair-${surface}`}
      aria-busy={busy || undefined}
    >
      {surface === 'settings' ? [fields.self, fields.other] : [fields.other, fields.self]}
      {error && <p id={errorId} className="language-runtime-error" role="alert">{uiLanguage.language === 'en' ? 'Could not change the meeting language. Try again.' : error}</p>}
    </div>
  )
}
