import { useEffect, useId, useRef, useState } from 'react'
import type { CalendarCandidateEvent } from '@shared/history'
import type { MinutesConfirmChoice } from '@shared/minutesRecord'
import { useUiLanguage } from '../language/UiLanguageProvider'

export function ConfirmSheet({
  stamp,
  defaultTitle,
  onClose,
  onConfirmed,
  onOpenCalendarSettings
}: {
  stamp: string
  defaultTitle: string
  onClose: () => void
  onConfirmed: () => void
  onOpenCalendarSettings?: () => void
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [title, setTitle] = useState(defaultTitle)
  const [candidates, setCandidates] = useState<CalendarCandidateEvent[]>([])
  /** S78-3: 前に紐付けた予定(今の候補に無くても選択肢として残す) */
  const [storedLink, setStoredLink] = useState<{ eventId: string; title: string; calendar: string } | null>(null)
  /** S78-4: 自分のカレンダーが未設定なら候補を出さず、選ぶ導線を出す */
  const [myCalendarsSet, setMyCalendarsSet] = useState(true)
  const [myCalendarsStale, setMyCalendarsStale] = useState(false)
  const [choice, setChoice] = useState<MinutesConfirmChoice>({ kind: 'new' })
  const [calendarSettings, setCalendarSettings] = useState<{ calendarSync: boolean | null; calendarTargetId: string | null }>({
    calendarSync: null,
    calendarTargetId: null
  })
  const [calendars, setCalendars] = useState<Array<{ id: string; title: string }>>([])
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    // S78-3: 前に選んだ紐付け・「紐付けない」を初期選択にする(確定し直しで利用者の選択を消さない)。自動の候補は選ばない
    void window.cockpit?.minutesRecordGet?.(stamp).then(record => {
      if (!active || !record) return
      if (record.linkedEvent) { setStoredLink(record.linkedEvent); setChoice({ kind: 'link', ...record.linkedEvent }) }
      else if (record.linkedNone) setChoice({ kind: 'none' })
    }).catch(() => {})
    void window.cockpit?.listCalendars().then(value => {
      if (active) setCalendars(value ?? [])
    }).catch(() => { if (active) setCalendars([]) })
    void window.cockpit?.getSettings().then(settings => {
      if (!active) return
      const next = { calendarSync: settings?.calendarSync === true, calendarTargetId: settings?.calendarTargetId ?? null }
      setCalendarSettings(next)
      if (!next.calendarSync) return
      void window.cockpit?.calendarCandidates(stamp).then(result => {
        if (!active) return
        setCandidates(result?.candidates ?? [])
        setMyCalendarsSet(result?.myCalendarsSet !== false)
        setMyCalendarsStale(result?.myCalendarsStale === true)
      }).catch(() => { if (active) setCandidates([]) })
    }).catch(() => {
      if (active) setCalendarSettings({ calendarSync: false, calendarTargetId: null })
    })
    return () => { active = false }
  }, [stamp])

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
    const keydown = (event: KeyboardEvent): void => {
      // 別のシートが上に重なっているときは、そのシートの Escape でこのシートまで閉じない
      if (!dialogRef.current?.contains(document.activeElement)) return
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
      const result = await window.cockpit?.minutesConfirm({ stamp, title, choice })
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
        {storedLink && !candidates.some(candidate => candidate.eventId === storedLink.eventId) && <label className="confirm-sheet-choice">
          <input type="radio" name="calendar-choice" checked={choice.kind === 'link' && choice.eventId === storedLink.eventId}
            onChange={() => setChoice({ kind: 'link', ...storedLink })} />
          <span><strong>{storedLink.title}</strong><small>{storedLink.calendar}</small></span>
        </label>}
        {candidates.filter(candidate => candidate.eventId).map(candidate => {
          const attendeeNames = (candidate.attendees ?? []).filter(attendee => !attendee.isCurrentUser)
            .map(attendee => attendee.name || attendee.email).filter(Boolean).join('、')
          return <label className="confirm-sheet-choice" key={candidate.eventId}>
            <input type="radio" name="calendar-choice" checked={choice.kind === 'link' && choice.eventId === candidate.eventId}
              onChange={() => {
                setChoice({ kind: 'link', eventId: candidate.eventId!, title: candidate.title, calendar: candidate.calendar })
                setTitle(candidate.title)
              }} />
            <span><strong>{candidate.title}</strong><small>{candidate.calendar}{attendeeNames ? ` · ${attendeeNames}` : ''}</small></span>
          </label>
        })}
        {calendarSettings.calendarSync === true && !myCalendarsSet && <p className="confirm-sheet-note" data-my-calendars="unset">
          {myCalendarsStale
            ? t('前に選んだカレンダーが見つかりません。もう一度選んでください。', 'The calendars you chose before are no longer found. Please choose again.')
            : t('自分のカレンダーが選ばれていないため、予定の候補を出していません。', 'No calendars are chosen as yours, so no events are suggested.')}{' '}
          {onOpenCalendarSettings && <button type="button" className="link" onClick={() => { onClose(); onOpenCalendarSettings() }}>
            {t('自分のカレンダーを選ぶ', 'Choose your calendars')}
          </button>}
        </p>}
        <label className="confirm-sheet-choice">
          <input type="radio" name="calendar-choice" checked={choice.kind === 'new'} onChange={() => setChoice({ kind: 'new' })} />
          <span>{t('新しい予定を作成', 'Create a new event')}</span>
        </label>
        <label className="confirm-sheet-choice">
          <input type="radio" name="calendar-choice" checked={choice.kind === 'none'} onChange={() => setChoice({ kind: 'none' })} />
          <span>{t('紐付けない', 'Do not link')}</span>
        </label>
      </fieldset>

      {calendarSettings.calendarSync === false && <p>{t(
        'カレンダーには書き込みません（設定で ON にすると予定に残ります）',
        'Calendar writing is off. Turn it on in Settings to keep an event.'
      )}</p>}
      <div className="confirm-sheet-calendar">
        <span>{t('書き込み先カレンダー', 'Destination calendar')}</span>
        <strong>{calendarSettings.calendarTargetId === null
          ? t('自動通訳くん(自動作成)', '自動通訳くん (created automatically)')
          : calendars.find(calendar => calendar.id === calendarSettings.calendarTargetId)?.title
            ?? t('選択したカレンダー（現在利用不可）', 'Selected calendar (currently unavailable)')}</strong>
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
