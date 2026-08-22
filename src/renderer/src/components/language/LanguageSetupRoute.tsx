import { useEffect, useMemo, useRef, useState } from 'react'
import {
  canonicalizeEnabledLanguages,
  hasAnyBidirectionalAvailable,
  isKnownLanguageId,
  searchLanguages,
  summarizePairCapability,
  type KnownLanguageId,
  type LanguageCatalog,
  type LanguageMode,
  type LanguageProfileDraft,
  type LanguageProfileV1
} from '@shared/languageProfile'
import { LANGUAGE_MODE_LABEL, SAME_LANGUAGE_COPY } from './copy'
import { CapabilityMatrix } from './CapabilityMatrix'

export function LanguageSetupRoute({
  catalog,
  initialDraft,
  onComplete,
  onProgress,
  externalError
}: {
  catalog: LanguageCatalog
  initialDraft: LanguageProfileDraft
  onComplete: (profile: LanguageProfileV1) => Promise<void> | void
  onProgress?: (draft: LanguageProfileDraft, currentStep: 1 | 2 | 3) => void
  externalError?: string | null
}): React.JSX.Element {
  const [draft, setDraft] = useState(initialDraft)
  const [step, setStep] = useState<1 | 2 | 3>((initialDraft.confirmedThroughStep + 1) as 1 | 2 | 3)
  const [search, setSearch] = useState('')
  const [workSearch, setWorkSearch] = useState('')
  const [expandedLanguage, setExpandedLanguage] = useState<KnownLanguageId | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const onProgressRef = useRef(onProgress)
  const publishedProgressRef = useRef<{
    draft: LanguageProfileDraft
    step: 1 | 2 | 3
  } | null>(null)
  onProgressRef.current = onProgress

  function publishProgress(nextDraft: LanguageProfileDraft, nextStep: 1 | 2 | 3): void {
    const previous = publishedProgressRef.current
    if (previous?.draft === nextDraft && previous.step === nextStep) return
    publishedProgressRef.current = { draft: nextDraft, step: nextStep }
    onProgressRef.current?.(nextDraft, nextStep)
  }

  function replaceDraft(nextDraft: LanguageProfileDraft): void {
    publishProgress(nextDraft, step)
    setDraft(nextDraft)
  }

  useEffect(() => headingRef.current?.focus(), [step])
  useEffect(() => publishProgress(draft, step), [draft, step])
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  useEffect(() => {
    if (externalError) errorRef.current?.focus()
  }, [externalError])

  const languages = useMemo(() => searchLanguages(search, catalog), [catalog, search])
  const workLanguages = useMemo(() => searchLanguages(workSearch, catalog), [catalog, workSearch])
  const primary = draft.primaryLanguage
  const selectedPairModeAvailable = useMemo(() => {
    const target = draft.defaultMeetingLanguage
    const mode = draft.preferredMode
    if (!primary || !target || !mode || primary === target) return null
    return (['local', 'direct', 'relay'] as const).some((path) => {
      const forward = catalog.capabilities.some(
        (row) => row.source === primary && row.target === target && row.mode === mode && row.path === path
      )
      const reverse = catalog.capabilities.some(
        (row) => row.source === target && row.target === primary && row.mode === mode && row.path === path
      )
      return forward && reverse
    })
  }, [catalog, draft.defaultMeetingLanguage, draft.preferredMode, primary])

  function goForward(): void {
    setError(null)
    if (step === 1 && !draft.primaryLanguage) {
      setError('主に話す言語を選んでください。')
      return
    }
    if (step === 2 && draft.enabledLanguages.length < 2) {
      setError('仕事や会話で使う言語を2つ以上選んでください。')
      return
    }
    const nextDraft = { ...draft, confirmedThroughStep: step as 1 | 2 }
    const nextStep = (step + 1) as 2 | 3
    publishProgress(nextDraft, nextStep)
    setDraft(nextDraft)
    setStep(nextStep)
  }

  function choosePrimary(id: KnownLanguageId): void {
    const enabledLanguages = [id, ...draft.enabledLanguages.filter((item) => item !== id)]
    replaceDraft({
      ...draft,
      primaryLanguage: id,
      enabledLanguages,
      defaultMeetingLanguage:
        draft.defaultMeetingLanguage === id ||
        (draft.defaultMeetingLanguage !== null && !enabledLanguages.includes(draft.defaultMeetingLanguage))
          ? null
          : draft.defaultMeetingLanguage
    })
  }

  function toggleLanguage(id: KnownLanguageId, checked: boolean): void {
    if (id === primary) return
    const enabledLanguages = checked
      ? [...draft.enabledLanguages, id]
      : draft.enabledLanguages.filter((item) => item !== id)
    replaceDraft({
      ...draft,
      enabledLanguages,
      defaultMeetingLanguage: draft.defaultMeetingLanguage !== null && enabledLanguages.includes(draft.defaultMeetingLanguage)
        ? draft.defaultMeetingLanguage
        : null
    })
  }

  async function complete(): Promise<void> {
    if (pending) return
    if (!primary || !draft.defaultMeetingLanguage || !draft.preferredMode) {
      setError('相手の言語と機能を選んでください。')
      return
    }
    if (primary === draft.defaultMeetingLanguage) {
      setError(SAME_LANGUAGE_COPY)
      return
    }
    if (selectedPairModeAvailable === false) {
      setError('この言語と機能は現在利用できません。')
      return
    }
    setPending(true)
    setError(null)
    const profile: LanguageProfileV1 = {
      schemaVersion: 1,
      catalogRevision: catalog.identity.catalogRevision,
      catalogManifestSha256: catalog.identity.catalogManifestSha256,
      status: 'complete',
      primaryLanguage: primary,
      enabledLanguages: canonicalizeEnabledLanguages(draft.enabledLanguages, catalog),
      defaultMeetingLanguage: draft.defaultMeetingLanguage,
      preferredMode: draft.preferredMode
    }
    try {
      await onComplete(profile)
    } catch {
      setError('保存できませんでした。入力内容は保持されています。もう一度お試しください。')
    } finally {
      setPending(false)
    }
  }

  const title =
    step === 1
      ? '主に話す言語を選んでください'
      : step === 2
        ? '仕事や会話で使う言語を選んでください'
        : '相手の言語と機能を確認してください'

  return (
    <main
      aria-label="言語設定"
      aria-busy={pending || undefined}
      className="language-setup-route"
      data-language-shared-root="setup"
    >
      <header className="language-setup-header">
        <p className="language-step" aria-label={`3ステップ中${step}ステップ目`}>
          言語設定 · {step} / 3
        </p>
        <h1 ref={headingRef} tabIndex={-1}>{title}</h1>
        <p className="language-setup-description">
          {step === 1
            ? 'まず、あなたが主に使う言語を確認します。後から設定で変更できます。'
            : step === 2
              ? '仕事や会話で使う言語だけを選びます。品質と利用可能性は組み合わせごとに確認できます。'
              : '最初の会議で使う相手の言語と機能を選びます。'}
        </p>
        <div className="language-progress-track" aria-hidden="true">
          {[1, 2, 3].map((item) => <span key={item} className={item <= step ? 'complete' : ''} />)}
        </div>
      </header>
      {(error || externalError) && <div ref={errorRef} role="alert" tabIndex={-1} id="language-setup-error">{error || externalError}</div>}

      {step === 1 && (
        <fieldset aria-describedby={error || externalError ? 'language-setup-error' : undefined}>
          <legend>主に話す言語</legend>
          <label>
            言語を検索
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <div className="language-option-list">
            {languages.map((language) => (
              <label key={language.id} className="language-primary-option">
                <input
                  type="radio"
                  name="primary-language"
                  checked={primary === language.id}
                  onChange={() => choosePrimary(language.id)}
                />
                <span>{language.labelJa}<small><bdi lang={language.id}>{language.endonym}</bdi></small></span>
              </label>
            ))}
            {languages.length === 0 && <p role="status">一致する言語はありません。検索条件を変えてください。</p>}
          </div>
        </fieldset>
      )}

      {step === 2 && (
        <fieldset aria-describedby={error || externalError ? 'language-setup-error' : undefined}>
          <legend>仕事や会話で使う言語</legend>
          <label>
            仕事や会話で使う言語を検索
            <input type="search" value={workSearch} onChange={(event) => setWorkSearch(event.target.value)} />
          </label>
          <div className="language-option-list">
          {workLanguages.map((language) => {
            const available =
              language.id === primary ||
              (primary !== null && hasAnyBidirectionalAvailable(primary, language.id, catalog))
            const checked = draft.enabledLanguages.includes(language.id)
            const summary = primary && language.id !== primary
              ? summarizePairCapability(primary, language.id, catalog)
              : { available: true, label: '主に話す言語', modes: [] }
            const statusId = `setup-language-status-${language.id}`
            const detailId = `setup-language-detail-${language.id}`
            return (
              <div key={language.id} className="language-choice-row">
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={language.id === primary || !available}
                    aria-describedby={statusId}
                    onChange={(event) => toggleLanguage(language.id, event.target.checked)}
                  />
                  {language.labelJa} / <bdi lang={language.id}>{language.endonym}</bdi>
                  {primary === 'ja' && ['ja', 'en', 'zh-Hans', 'ko'].includes(language.id) && available ? '（おすすめ）' : ''}
                </label>
                <span id={statusId}>{summary.label}</span>
                {primary && language.id !== primary && (
                  <button
                    type="button"
                    aria-expanded={expandedLanguage === language.id}
                    aria-controls={detailId}
                    aria-label={`${language.labelJa}の利用可能な処理を${expandedLanguage === language.id ? '収納' : '表示'}`}
                    onClick={() => setExpandedLanguage((current) => current === language.id ? null : language.id)}
                  >
                    {expandedLanguage === language.id ? '詳細を閉じる' : '品質と利用可能性'}
                  </button>
                )}
                {primary && expandedLanguage === language.id && (
                  <div id={detailId}><CapabilityMatrix source={primary} target={language.id} catalog={catalog} /></div>
                )}
              </div>
            )
          })}
          {workLanguages.length === 0 && <p role="status">一致する言語はありません。検索条件を変えてください。</p>}
          </div>
        </fieldset>
      )}

      {step === 3 && (
        <fieldset>
          <legend>会議で使う組み合わせ</legend>
          <label>
            自分の言語
            <select value={primary ?? ''} disabled>
              {primary && <option value={primary}>{catalog.listed.find((item) => item.id === primary)?.labelJa}</option>}
            </select>
          </label>
          <label>
            相手の言語
            <select
              value={draft.defaultMeetingLanguage ?? ''}
              aria-describedby={error || externalError ? 'language-setup-error' : undefined}
              onChange={(event) => {
                const value = event.target.value
                replaceDraft({ ...draft, defaultMeetingLanguage: isKnownLanguageId(value) ? value : null })
              }}
            >
              <option value="">選択してください</option>
              {draft.enabledLanguages.map((id) => (
                <option key={id} value={id}>{catalog.listed.find((item) => item.id === id)?.labelJa ?? id}</option>
              ))}
            </select>
          </label>
          <label>
            会議開始時の機能
            <select
              value={draft.preferredMode ?? ''}
              onChange={(event) => replaceDraft({ ...draft, preferredMode: (event.target.value || null) as LanguageMode | null })}
            >
              <option value="">選択してください</option>
              {(Object.keys(LANGUAGE_MODE_LABEL) as LanguageMode[]).map((mode) => (
                <option key={mode} value={mode}>{LANGUAGE_MODE_LABEL[mode]}</option>
              ))}
            </select>
          </label>
          {selectedPairModeAvailable === false && (
            <p role="status">この言語と機能は現在利用できません。</p>
          )}
        </fieldset>
      )}

      <footer className="language-setup-actions">
        {step > 1 && <button type="button" disabled={pending} onClick={() => { setError(null); setStep((step - 1) as 1 | 2) }}>戻る</button>}
        {step < 3 ? (
          <button type="button" onClick={goForward}>次へ</button>
        ) : (
          <button type="button" disabled={pending || selectedPairModeAvailable === false} onClick={() => void complete()}>{pending ? '保存中…' : '設定を完了'}</button>
        )}
      </footer>
      <div role="status" aria-live="polite">{pending ? '言語設定を保存しています。' : ''}</div>
    </main>
  )
}
