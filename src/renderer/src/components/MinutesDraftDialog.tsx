import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { MinutesBackend, MinutesBackendOption, MinutesDraft, MinutesDraftProgress, MinutesDraftSaveResult } from '@shared/minutesV2/types'
import { replaceName } from '@shared/minutesV2/render'
import { useUiLanguage } from '../language/UiLanguageProvider'

/**
 * S76: 詳細議事録 v2 のポップアップ(MINUTES-REBUILD §2)。
 * 生成先の選択(クラウドが使えるときだけ)→ 生成中(進捗・中止)→ 校正(本文・話者名・用語の置換)→ 保存。
 */
type Step =
  | { kind: 'loading' }
  | { kind: 'choose'; stamp: string; options: MinutesBackendOption[] }
  | { kind: 'generating'; stamp: string; backend: MinutesBackend; progress: MinutesDraftProgress | null }
  | { kind: 'review'; draft: MinutesDraft }
  | { kind: 'error'; message: string }

export function MinutesDraftDialog({
  stamp,
  onClose,
  onSaved
}: {
  /** 省略 = 開いている会議 */
  stamp?: string
  onClose: () => void
  onSaved: (result: MinutesDraftSaveResult) => void
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState<Step>({ kind: 'loading' })
  const [markdown, setMarkdown] = useState('')
  const [names, setNames] = useState<Record<string, string>>({})
  const [find, setFind] = useState('')
  const [replace, setReplace] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const busy = step.kind === 'generating' || saving

  const generate = useCallback(async (target: string, backend: MinutesBackend) => {
    setStep({ kind: 'generating', stamp: target, backend, progress: null })
    const result = await window.cockpit?.minutesDraftStart({ stamp: target, backend })
    if (!result) { setStep({ kind: 'error', message: t('議事録を作成できませんでした', 'Could not create the minutes.') }); return }
    if (!result.ok) {
      if (result.cancelled) { onClose(); return }
      setStep({ kind: 'error', message: result.error })
      return
    }
    setMarkdown(result.draft.markdown)
    setNames(Object.fromEntries(result.draft.roster.entries.map((entry) => [entry.speaker, entry.name])))
    setStep({ kind: 'review', draft: result.draft })
  }, [onClose, t])

  useEffect(() => {
    let active = true
    void window.cockpit?.minutesDraftOptions(stamp).then((value) => {
      if (!active) return
      if (!value?.stamp) { setStep({ kind: 'error', message: t('議事録を作る会議が見つかりません', 'No meeting was found for the minutes.') }); return }
      const cloud = value.options.find((option) => option.backend === 'cloud')
      // クラウドが使えないときは選ばせずに端末内で作る
      if (!cloud?.available) void generate(value.stamp, 'local')
      else setStep({ kind: 'choose', stamp: value.stamp, options: value.options })
    }).catch(() => { if (active) setStep({ kind: 'error', message: t('議事録を作成できませんでした', 'Could not create the minutes.') }) })
    return () => { active = false }
  }, [generate, stamp, t])

  useEffect(() => window.cockpit?.on(IPC.M2R.MINUTES_DRAFT_PROGRESS, (value) => {
    const progress = value as MinutesDraftProgress
    setStep((current) => current.kind === 'generating' && current.stamp === progress.stamp ? { ...current, progress } : current)
  }), [])

  useEffect(() => {
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [busy, onClose])

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('button.primary, button, textarea')?.focus({ preventScroll: true })
  }, [step.kind])

  const rename = (speaker: string, next: string): void => {
    const previous = names[speaker] ?? ''
    setNames((current) => ({ ...current, [speaker]: next }))
    if (previous.trim() && next.trim()) setMarkdown((current) => replaceName(current, previous, next))
  }

  const applyReplace = (): void => {
    if (!find.trim()) return
    setMarkdown((current) => replaceName(current, find, replace))
    setFind('')
    setReplace('')
  }

  const save = async (): Promise<void> => {
    if (step.kind !== 'review') return
    setSaving(true)
    setSaveError('')
    try {
      const result = await window.cockpit?.minutesDraftSave({ stamp: step.draft.meta.stamp, markdown, names })
      if (result?.ok) { onSaved(result); onClose(); return }
      setSaveError(result?.error ?? t('議事録を保存できませんでした', 'Could not save the minutes.'))
    } finally {
      setSaving(false)
    }
  }

  const progressText = (progress: MinutesDraftProgress | null): string => {
    if (!progress || progress.phase === 'preparing') return t('会議の記録と予定を読み込んでいます…', 'Reading the meeting record and calendar event…')
    if (progress.phase === 'finishing') return t('仕上げています…', 'Finishing…')
    return t('議事録を作成しています… {done}/{total}', 'Creating the minutes… {done}/{total}', { done: String(progress.done), total: String(progress.total) })
  }

  return (
    <div className="confirm-sheet-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy && step.kind !== 'review') onClose() }}>
      <div ref={dialogRef} className={`confirm-sheet minutes-draft${step.kind === 'review' ? ' minutes-draft-review' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{t('詳細議事録', 'Detailed minutes')}</h2>

        {step.kind === 'loading' && <p className="minutes-draft-note">{t('準備しています…', 'Preparing…')}</p>}

        {step.kind === 'choose' && <>
          <p className="minutes-draft-note">{t('どこで作成するかを選んでください。', 'Choose where to create the minutes.')}</p>
          <div className="minutes-draft-choices">
            <button type="button" className="minutes-draft-choice" onClick={() => void generate(step.stamp, 'local')}>
              <strong>{t('端末内で作成', 'Create on this Mac')}</strong>
              <small>{t('無料。会議の内容はこの Mac の外へ出ません。1時間の会議で数分かかります。', 'Free. Meeting content stays on this Mac. About a few minutes for a one-hour meeting.')}</small>
            </button>
            {step.options.filter((option) => option.backend === 'cloud').map((option) => (
              <button key="cloud" type="button" className="minutes-draft-choice" disabled={!option.available} onClick={() => void generate(step.stamp, 'cloud')}>
                <strong>{t('クラウドで作成(高品質)', 'Create in the cloud (higher quality)')}</strong>
                <small>{option.available
                  ? t('文字起こしをクラウドの AI へ送って作成します。1分ほどです。', 'Sends the transcript to a cloud AI. Takes about a minute.')
                  : option.reason}</small>
              </button>
            ))}
          </div>
          <div className="confirm-sheet-actions">
            <button type="button" className="secondary" onClick={onClose}>{t('キャンセル', 'Cancel')}</button>
          </div>
        </>}

        {step.kind === 'generating' && <>
          <p className="minutes-draft-note" aria-live="polite">{progressText(step.progress)}</p>
          {step.progress?.phase === 'generating' && step.progress.total > 0 &&
            <progress className="minutes-draft-progress" max={step.progress.total} value={step.progress.done} />}
          <div className="confirm-sheet-actions">
            <button type="button" className="secondary" onClick={() => void window.cockpit?.minutesDraftCancel()}>{t('中止', 'Stop')}</button>
          </div>
        </>}

        {step.kind === 'error' && <>
          <p className="confirm-sheet-error">{step.message}</p>
          <div className="confirm-sheet-actions">
            <button type="button" className="secondary" onClick={onClose}>{t('閉じる', 'Close')}</button>
          </div>
        </>}

        {step.kind === 'review' && <>
          <p className="minutes-draft-note">
            {step.draft.meta.title}{step.draft.meta.calendarTitle ? ` ・ ${step.draft.meta.calendarTitle}` : ''}
            {' ・ '}{step.draft.backend === 'cloud' ? t('クラウドで作成', 'Created in the cloud') : t('端末内で作成', 'Created on this Mac')}
          </p>
          <fieldset className="minutes-draft-speakers">
            <legend>{t('話者の名前', 'Speaker names')}</legend>
            {step.draft.roster.entries.map((entry) => (
              <label key={entry.speaker} className="minutes-draft-speaker">
                <span>{entry.speaker === 'me' ? t('自分', 'Me') : t('相手', 'Other')}{entry.inferred ? ` ${t('(予定から推定)', '(inferred from the calendar)')}` : ''}</span>
                <input
                  list={`${titleId}-candidates`}
                  defaultValue={entry.name}
                  onBlur={(event) => rename(entry.speaker, event.currentTarget.value)}
                />
              </label>
            ))}
            <datalist id={`${titleId}-candidates`}>
              {step.draft.roster.candidates.map((name) => <option key={name} value={name} />)}
            </datalist>
          </fieldset>
          <div className="minutes-draft-replace">
            <input value={find} placeholder={t('置き換える語(例: 聞き違えた名前)', 'Text to replace (e.g. a misheard name)')} onChange={(event) => setFind(event.currentTarget.value)} />
            <span aria-hidden="true">→</span>
            <input value={replace} placeholder={t('正しい語', 'Correct text')} onChange={(event) => setReplace(event.currentTarget.value)} />
            <button type="button" className="secondary mini" disabled={!find.trim()} onClick={applyReplace}>{t('すべて置換', 'Replace all')}</button>
          </div>
          <textarea
            className="minutes-draft-editor"
            aria-label={t('議事録の本文', 'Minutes text')}
            value={markdown}
            spellCheck={false}
            onChange={(event) => setMarkdown(event.currentTarget.value)}
          />
          {step.draft.composed.pendingTurnIds.length > 0 &&
            <p className="minutes-draft-note">{t('一部の発言({count}件)はまとめられませんでした。文字起こし全文で確認できます。', 'Some utterances ({count}) could not be summarized. They remain in the full transcript.', { count: String(step.draft.composed.pendingTurnIds.length) })}</p>}
          {saveError && <p className="confirm-sheet-error">{saveError}</p>}
          <div className="confirm-sheet-actions">
            <button type="button" className="secondary" disabled={saving} onClick={onClose}>{t('保存しない', 'Discard')}</button>
            <button type="button" className="primary" disabled={saving || !markdown.trim()} onClick={() => void save()}>
              {saving ? t('保存しています…', 'Saving…') : t('保存する', 'Save')}
            </button>
          </div>
        </>}
      </div>
    </div>
  )
}
