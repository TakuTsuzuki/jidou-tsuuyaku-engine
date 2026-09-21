import { useEffect, useId, useRef, useState } from 'react'
import type { CalendarCandidateEvent } from '@shared/history'
import type { MinutesConfirmChoice } from '@shared/minutesRecord'
import { useUiLanguage } from '../language/UiLanguageProvider'

export function ConfirmSheet({
  stamp,
  defaultTitle,
  entitled,
  onClose,
  onConfirmed,
  onOpenCalendarSettings
}: {
  stamp: string
  defaultTitle: string
  /** S74-5: renderer が持つ有料の事実。main はこれを信頼する(端末内機能で損失は有界) */
  entitled: boolean
  onClose: () => void
  onConfirmed: () => void
  onOpenCalendarSettings?: () => void
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [title, setTitle] = useState(defaultTitle)
  const [candidates, setCandidates] = useState<CalendarCandidateEvent[]>([])
  const [choice, setChoice] = useState<MinutesConfirmChoice>({ kind: 'new' })
  const [calendarId, setCalendarId] = useState<string | null>(null)
  const [calendarName, setCalendarName] = useState(t('自動通訳くんカレンダー', '自動通訳くん calendar'))
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([
      window.cockpit?.calendarCandidates(stamp),
      window.cockpit?.getSettings(),
      window.cockpit?.listCalendars()
    ]).then(([candidateResult, settings, calendars]) => {
      if (!active) return
      const next = candidateResult?.candidates ?? []
      setCandidates(next)
      const first = next.find(candidate => candidate.eventId)
      setChoice(first?.eventId
        ? { kind: 'link', eventId: first.eventId, title: first.title, calendar: first.calendar }
        : { kind: 'new' })
      const targetId = settings?.calendarTargetId ?? null
      setCalendarId(targetId)
      const selected = calendars?.find(calendar => calendar.id === targetId)
      if (selected) setCalendarName(selected.title)
    }).catch(() => { /* 候補読取失敗でも新規/紐付けなしは選べる */ })
    return () => { active = false }
  }, [stamp])

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !working) onClose()
      if (event.key !== 'Tab' || !dialogRef.current) return
      const controls = [...dialogRef.current.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')]
      if (controls.length === 0) return
      const first = controls[0], last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [onClose, working])

  const confirm = async (): Promise<void> => {
    setWorking(true)
    setError('')
    try {
      const result = await window.cockpit?.minutesConfirm({ stamp, entitled, title, choice, calendarId })
      if (result?.ok) { onConfirmed(); return }
      setError(result?.reason === 'calendar_failed'
        ? t('カレンダーへの書き込みに失敗しました', 'Could not write to the calendar.')
        : t('議事録を確定できませんでした', 'Could not confirm the minutes.'))
    } catch {
      setError(t('議事録を確定できませんでした', 'Could not confirm the minutes.'))
    } finally {
      setWorking(false)
    }
  }

  return <div className="confirm-sheet-backdrop" onMouseDown={event => {
    if (!working && event.target === event.currentTarget) onClose()
  }}>
    <div ref={dialogRef} className="confirm-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <h2 id={titleId}>{t('議事録を確定', 'Confirm minutes')}</h2>
      <label className="confirm-sheet-title">
        <span>{t('題名', 'Title')}</span>
        <input value={title} disabled={working} onChange={event => setTitle(event.target.value)} />
      </label>

      <fieldset disabled={working}>
        <legend>{t('予定への紐付け', 'Calendar link')}</legend>
        {candidates.filter(candidate => candidate.eventId).map(candidate => {
          const attendeeNames = (candidate.attendees ?? []).filter(attendee => !attendee.isCurrentUser)
            .map(attendee => attendee.name || attendee.email).filter(Boolean).join('、')
          return <label className="confirm-sheet-choice" key={candidate.eventId}>
            <input type="radio" name="calendar-choice" checked={choice.kind === 'link' && choice.eventId === candidate.eventId}
              onChange={() => setChoice({ kind: 'link', eventId: candidate.eventId!, title: candidate.title, calendar: candidate.calendar })} />
            <span><strong>{candidate.title}</strong><small>{candidate.calendar}{attendeeNames ? ` · ${attendeeNames}` : ''}</small></span>
          </label>
        })}
        <label className="confirm-sheet-choice">
          <input type="radio" name="calendar-choice" checked={choice.kind === 'new'} onChange={() => setChoice({ kind: 'new' })} />
          <span>{t('新しい予定を作成', 'Create a new event')}</span>
        </label>
        <label className="confirm-sheet-choice">
          <input type="radio" name="calendar-choice" checked={choice.kind === 'none'} onChange={() => setChoice({ kind: 'none' })} />
          <span>{t('紐付けない', 'Do not link')}</span>
        </label>
      </fieldset>

      <div className="confirm-sheet-calendar">
        <span>{t('書き込み先カレンダー', 'Destination calendar')}</span>
        <strong>{calendarName}</strong>
        {onOpenCalendarSettings && <button type="button" className="link" disabled={working} onClick={() => {
          onClose()
          onOpenCalendarSettings()
        }}>
          {t('設定で変更', 'Change in Settings')}
        </button>}
      </div>
      {error && <p className="confirm-sheet-error" role="alert">{error}</p>}
      <div className="confirm-sheet-actions">
        <button type="button" className="secondary" disabled={working} onClick={onClose}>{t('キャンセル', 'Cancel')}</button>
        <button type="button" className="primary" disabled={working} onClick={() => void confirm()}>
          {working ? t('確定中…', 'Confirming…') : t('確定して終了', 'Confirm and finish')}
        </button>
      </div>
    </div>
  </div>
}
