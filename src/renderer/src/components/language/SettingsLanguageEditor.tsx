import { useCallback, useEffect, useState } from 'react'
import { useLanguagePreferences } from '../../language/LanguagePreferencesProvider'
import { HeaderLanguageControls } from './HeaderLanguageControls'
import type {
  LocalTranslationPair,
  LocalTranslationReadiness
} from '../../../../shared/localTranslationReadiness'

const REVIEW_COPY = '以前の言語設定の一部を引き継げませんでした。言語を確認してください。'

export function SettingsLanguageEditor(): React.JSX.Element {
  const language = useLanguagePreferences()
  const pair: LocalTranslationPair | null = language.snapshot.preferences.otherLanguage === null ||
    language.snapshot.preferences.otherLanguage === language.snapshot.preferences.selfLanguage
    ? null // S46: 同一言語ペア=翻訳なし(Apple言語データの準備確認は不要)
    : {
        source: language.snapshot.preferences.selfLanguage,
        target: language.snapshot.preferences.otherLanguage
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
      <h3 id="settings-language-heading">言語</h3>
      {language.snapshot.issue === 'migration_review_required' && (
        <p className="language-migration-review">{REVIEW_COPY}</p>
      )}
      {language.snapshot.hydration === 'read_error' && (
        <p className="language-settings-error" role="alert">言語設定を復元できません</p>
      )}
      <HeaderLanguageControls surface="settings" />
      {pair && readiness !== null && (
        <div className="local-translation-readiness" aria-live="polite">
          <p>
            {readiness === 'checking' && 'ローカル翻訳の状態を確認しています。'}
            {readiness === 'installed' && 'ローカル翻訳を利用できます。'}
            {readiness === 'supported' && 'ローカル翻訳の言語データを準備してください。'}
            {readiness === 'unsupported' && 'この言語ペアのローカル翻訳は利用できません。クラウドを使用してください。'}
            {readiness === 'unknown' && 'ローカル翻訳の状態を確認できません。録音と文字起こしは利用できます。'}
          </p>
          <div className="local-translation-readiness-actions">
            {readiness === 'supported' && (
              <button type="button" onClick={() => { void prepare() }}>言語データを準備</button>
            )}
            {readiness !== 'checking' && readiness !== 'unsupported' && (
              <button type="button" onClick={() => { void refresh() }}>再確認</button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
