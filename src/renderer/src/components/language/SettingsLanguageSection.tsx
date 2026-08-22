import { useMemo, useState } from 'react'
import { isKnownLanguageId, searchLanguages, summarizePairCapability, type LanguageCatalog, type LanguageMode, type LanguageProfileDraft } from '@shared/languageProfile'
import { LANGUAGE_MODE_LABEL } from './copy'

export function SettingsLanguageSection({
  catalog,
  value,
  onChange
}: {
  catalog: LanguageCatalog
  value: LanguageProfileDraft
  onChange: (draft: LanguageProfileDraft) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const results = useMemo(() => searchLanguages(query, catalog), [query, catalog])
  return (
    <section aria-labelledby="settings-language-heading" data-language-shared-root="settings">
      <h3 id="settings-language-heading">言語</h3>
      <label>
        主に話す言語
        <select value={value.primaryLanguage ?? ''} onChange={(event) => {
          if (!isKnownLanguageId(event.target.value)) return
          const primaryLanguage = event.target.value
          onChange({
            ...value,
            primaryLanguage,
            enabledLanguages: value.enabledLanguages.includes(primaryLanguage)
              ? value.enabledLanguages
              : [primaryLanguage, ...value.enabledLanguages],
            defaultMeetingLanguage: value.defaultMeetingLanguage === primaryLanguage ? null : value.defaultMeetingLanguage
          })
        }}>
          <option value="">選択してください</option>
          {catalog.listed.map((language) => <option key={language.id} value={language.id}>{language.labelJa} / {language.endonym}</option>)}
        </select>
      </label>
      <label>
        会議で既定にする相手の言語
        <select value={value.defaultMeetingLanguage ?? ''} onChange={(event) => onChange({
          ...value,
          defaultMeetingLanguage: isKnownLanguageId(event.target.value) ? event.target.value : null
        })}>
          <option value="">選択してください</option>
          {value.enabledLanguages.map((id) => <option key={id} value={id}>{catalog.listed.find((language) => language.id === id)?.labelJa ?? id}</option>)}
        </select>
      </label>
      <label>
        会議開始時の機能
        <select value={value.preferredMode ?? ''} onChange={(event) => onChange({ ...value, preferredMode: (event.target.value || null) as LanguageMode | null })}>
          <option value="">選択してください</option>
          {(Object.keys(LANGUAGE_MODE_LABEL) as LanguageMode[]).map((mode) => <option key={mode} value={mode}>{LANGUAGE_MODE_LABEL[mode]}</option>)}
        </select>
      </label>
      <label>
        言語を検索
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <ul>
        {results.map((language) => {
          const summary = value.primaryLanguage
            ? summarizePairCapability(value.primaryLanguage, language.id, catalog)
            : { available: false, label: '現在利用できません', modes: [] }
          const checked = value.enabledLanguages.includes(language.id)
          return (
            <li key={language.id}>
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={language.id === value.primaryLanguage || !summary.available}
                  aria-describedby={`language-status-${language.id}`}
                  onChange={(event) => {
                    const enabledLanguages = event.target.checked
                      ? [...value.enabledLanguages, language.id]
                      : value.enabledLanguages.filter((id) => id !== language.id)
                    onChange({ ...value, enabledLanguages })
                  }}
                />
                {language.labelJa} / <bdi lang={language.id}>{language.endonym}</bdi>
              </label>
              <span id={`language-status-${language.id}`}>{summary.label}</span>
            </li>
          )
        })}
      </ul>
      {results.length === 0 && <p role="status">一致する言語はありません。検索条件をクリアしてください。</p>}
    </section>
  )
}
