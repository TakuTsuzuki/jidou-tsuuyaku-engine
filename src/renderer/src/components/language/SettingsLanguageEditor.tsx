import { useCallback, useEffect, useState } from 'react'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'
import { HeaderLanguageControls } from './HeaderLanguageControls'
import { useUiLanguage } from '../../language/UiLanguageProvider'
import { pairRoutePresentation, routeForPair } from '@shared/pairRoute'
import type {
  LocalTranslationPair,
  LocalTranslationReadiness
} from '../../../../shared/localTranslationReadiness'

const REVIEW_COPY = '以前の言語設定の一部を引き継げませんでした。言語を確認してください。'

export function SettingsLanguageEditor({ showHeading = true }: { showHeading?: boolean } = {}): React.JSX.Element {
  const language = useLanguagePreferences()
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const preferences = language.snapshot.preferences
  const sameLanguage = preferences.otherLanguage !== null &&
    preferences.otherLanguage === preferences.selfLanguage
  const pair: LocalTranslationPair | null = preferences.otherLanguage === null || sameLanguage
    ? null // S46: 同一言語ペア=翻訳なし(Apple言語データの準備確認は不要)
    : {
        source: preferences.selfLanguage,
        target: preferences.otherLanguage
      }
  const [readiness, setReadiness] = useState<LocalTranslationReadiness | 'checking' | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!pair || !window.cockpit?.localTranslationReadiness) {
      setReadiness(null)
      return
    }
    setReadiness('checking')
    const result = await window.cockpit.localTranslationReadiness(pair)
    setReadiness(result.ok ? result.readiness : 'unknown')
  }, [pair?.source, pair?.target])

  useEffect(() => {
    let current = true
    if (!pair || !window.cockpit?.localTranslationReadiness) {
      setReadiness(null)
      return () => { current = false }
    }
    setReadiness('checking')
    void window.cockpit.localTranslationReadiness(pair).then((result) => {
      if (current) setReadiness(result.ok ? result.readiness : 'unknown')
    })
    return () => { current = false }
  }, [pair?.source, pair?.target])

  const prepare = async (): Promise<void> => {
    if (!pair || !window.cockpit?.prepareLocalTranslation) return
    setReadiness('checking')
    const result = await window.cockpit.prepareLocalTranslation(pair)
    setReadiness(result.ok ? result.readiness : 'unknown')
  }

  return (
    <section className="settings-language-editor" aria-labelledby="settings-language-heading">
      {showHeading && <h3 id="settings-language-heading">{t('言語', 'Languages')}</h3>}
      {language.snapshot.issue === 'migration_review_required' && (
        <p className="language-migration-review">{t(REVIEW_COPY, 'Some previous language settings could not be carried over. Please review them.')}</p>
      )}
      {language.snapshot.hydration === 'read_error' && (
        <p className="language-settings-error" role="alert">{t('言語設定を復元できません', 'Could not restore language settings')}</p>
      )}
      <HeaderLanguageControls surface="settings" />
      {preferences.otherLanguage !== null && !sameLanguage && (
        <p className="settings-note language-route-note" data-language-route={routeForPair(preferences.otherLanguage, preferences.selfLanguage).kind} aria-live="polite">
          {pairRoutePresentation(routeForPair(preferences.otherLanguage, preferences.selfLanguage), uiLanguage.language).sentence}
        </p>
      )}
      {sameLanguage && (
        <p className="settings-note language-mode-note" aria-live="polite">
          {t('同じ言語では通訳せず、録音・文字起こし・議事録を続けます。', 'When both languages are the same, interpretation stays off while recording, transcription, and minutes continue.')}
        </p>
      )}
      {pair && readiness !== null && (
        <div className="local-translation-readiness" aria-live="polite">
          <p>
            {readiness === 'checking' && t('ローカル翻訳の状態を確認しています。', 'Checking on-device translation…')}
            {readiness === 'installed' && t('ローカル翻訳を利用できます。', 'On-device translation is ready.')}
            {readiness === 'supported' && t('ローカル翻訳の言語データを準備してください。', 'Download the language data for on-device translation.')}
            {readiness === 'unsupported' && t('この言語ペアのローカル翻訳は利用できません。クラウドを使用してください。', "This language pair is not available on-device. Use Cloud for cloud translation.")}
            {readiness === 'unknown' && t('ローカル翻訳の状態を確認できません。録音と文字起こしは利用できます。', 'Translation readiness is unavailable. Recording and transcription remain available.')}
          </p>
          <div className="local-translation-readiness-actions">
            {readiness === 'supported' && (
              <button type="button" onClick={() => { void prepare() }}>{t('言語データを準備', 'Download language data')}</button>
            )}
            {readiness === 'unknown' && (
              <button type="button" onClick={() => { void refresh() }}>{t('再確認', 'Check again')}</button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
