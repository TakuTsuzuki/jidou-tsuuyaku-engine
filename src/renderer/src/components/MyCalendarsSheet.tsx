import { useEffect, useId, useRef, useState } from 'react'
import type { MyCalendarsView } from '@shared/myCalendars'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { MyCalendarsPicker } from './MyCalendarsPicker'

/**
 * S78-4: カレンダーとリンクするときに一度だけ聞く「どれがあなたのカレンダーですか」。
 * 推定を初期チェックにするが、利用者が「この選択で決定」を押すまで保存しない(黙った推定を採用しない)。
 * 「あとで」はこの起動中だけ閉じる。決めるまで予定は読まない(会議の題名・紐付けの候補に予定を使わない)。
 */
export function MyCalendarsSheet({
  view,
  onDecided,
  onLater
}: {
  view: MyCalendarsView
  onDecided: () => void
  onLater: () => void
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<string[]>(view.selected)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  const onLaterRef = useRef(onLater)
  onLaterRef.current = onLater
  const workingRef = useRef(working)
  workingRef.current = working
  // 開いたときに一度だけ中へ移し、閉じたら元の場所へ返す(親の再描画のたびに先頭へ戻さない)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  useEffect(() => {
    const keydown = (event: KeyboardEvent): void => {
      // 他のシートと重なっても、このシートに焦点があるときだけ応える
      if (!dialogRef.current?.contains(document.activeElement)) return
      if (event.key === 'Escape' && !workingRef.current) onLaterRef.current()
      if (event.key !== 'Tab' || !dialogRef.current) return
      const controls = [...dialogRef.current.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')]
      if (controls.length === 0) return
      const first = controls[0], last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])

  const decide = async (): Promise<void> => {
    setWorking(true)
    setError('')
    try {
      await window.cockpit?.saveSettings({ myCalendarIds: selected })
      onDecided()
    } catch {
      setError(t('保存できませんでした', 'Could not save.'))
    } finally {
      setWorking(false)
    }
  }

  return <div className="confirm-sheet-backdrop" data-my-calendars-sheet={view.status}>
    <div ref={dialogRef} className="confirm-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <h2 id={titleId}>{t('どれがあなたのカレンダーですか', 'Which calendars are yours?')}</h2>
      <p>{view.status === 'stale'
        ? t('前に選んだカレンダーが見つかりません。もう一度選んでください。', 'The calendars you chose before are no longer found. Please choose again.')
        : t('会議の予定を読むのは、ここで選んだカレンダーだけです。同僚など他の人のカレンダーは選ばないでください。', 'Meeting events are read only from the calendars you choose here. Do not choose calendars of other people, such as colleagues.')}</p>
      <MyCalendarsPicker view={view} selected={selected} disabled={working} onChange={setSelected} />
      <p className="settings-inline-note">{t('決めるまで、会議の題名や予定への紐付けにカレンダーの予定を使いません。設定の「保存とプライバシー」でいつでも変えられます。', 'Until you decide, calendar events are not used for meeting titles or linking. You can change this anytime in Settings > Storage & privacy.')}</p>
      {error && <p className="confirm-sheet-error" role="alert">{error}</p>}
      <div className="confirm-sheet-actions">
        <button type="button" className="secondary" disabled={working} onClick={onLater}>{t('あとで', 'Later')}</button>
        <button type="button" className="primary" disabled={working} onClick={() => void decide()}>
          {t('この選択で決定', 'Use this selection')}
        </button>
      </div>
    </div>
  </div>
}
