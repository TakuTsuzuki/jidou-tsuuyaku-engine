import { useEffect, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { MeetingIdleState } from '@shared/meetingIdle'
import appIcon from '../../../../build/icon.png'
import { useUiLanguage } from '../language/UiLanguageProvider'
import './MeetingActivityBar.css'

type IdleResponse = { id: number; action: 'continue' | 'stop'; status: 'pending' | 'failed' }

/** Main owns the meeting state and expands this same window for idle warnings. */
export function MeetingActivityBar(): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [idle, setIdle] = useState<MeetingIdleState>(null)
  const idleRef = useRef<MeetingIdleState>(null)
  const [response, setResponse] = useState<IdleResponse | null>(null)
  const [surfaceError, setSurfaceError] = useState<'read' | 'open' | null>(null)

  useEffect(() => {
    const bridge = window.meetingActivity
    if (!bridge) return
    let mounted = true
    let receivedEvent = false
    const publish = (next: MeetingIdleState): void => {
      if (!mounted) return
      const previous = idleRef.current
      idleRef.current = next
      setIdle(next)
      if (previous?.id !== next?.id || previous?.kind !== next?.kind) setResponse(null)
      setSurfaceError(current => current === 'read' ? null : current)
    }
    const off = bridge.on(IPC.M2R.MEETING_IDLE_STATE, (value) => {
      receivedEvent = true
      publish(value as MeetingIdleState)
    })
    void bridge.getIdleState().then((initial) => {
      if (!receivedEvent) publish(initial)
    }).catch(() => {
      if (mounted && !receivedEvent) setSurfaceError('read')
    })
    return () => { mounted = false; off() }
  }, [])

  const openMain = (): void => {
    setSurfaceError(null)
    void window.meetingActivity?.captionOpenMain().catch(() => setSurfaceError('open'))
  }
  const respond = async (id: number, action: 'continue' | 'stop'): Promise<void> => {
    if (response?.status === 'pending') return
    const request: IdleResponse = { id, action, status: 'pending' }
    setResponse(request)
    try {
      await window.meetingActivity?.respondToIdleWarning(id, action)
    } catch {
      if (idleRef.current?.id === id) {
        setResponse(current => current === request ? { ...request, status: 'failed' } : current)
      }
    } finally {
      setResponse(current => current === request ? null : current)
    }
  }

  if (!idle) {
    const label = t('議事録中 — 本体を開く', 'Capturing — open main window')
    return <button className="meeting-activity" aria-label={label}
      title={surfaceError === 'open' ? t('クリックして再試行', 'Click to retry')
        : surfaceError === 'read' ? t('状態を確認できません。本体を開いてください。', 'Could not check the status. Open the main window.') : label}
      onClick={openMain}>
      <span className="activity-orbit" aria-hidden="true" />
    </button>
  }

  const warning = idle.kind === 'warning'
  const stopping = idle.kind === 'stopping'
  const busy = response?.id === idle.id && response.status === 'pending'
  const responseFailed = response?.id === idle.id && response.status === 'failed'
  const remaining = warning ? Math.max(0, Math.ceil(idle.remainingSeconds)) : 0
  const time = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
  return <section className="activity-idle" role="alertdialog" aria-modal="false"
    aria-labelledby="activity-idle-app activity-idle-title" aria-describedby={warning ? 'activity-idle-message' : undefined}>
    <header className="activity-idle-brand">
      <img src={appIcon} alt="" width={28} height={28} />
      <span id="activity-idle-app" lang="ja" dir="ltr">自動通訳くん</span>
    </header>
    <h1 id="activity-idle-title"><span role={stopping ? 'status' : undefined}>{warning
      ? t('入力を終了しますか？', 'Stop capturing audio?')
      : stopping ? t('入力を終了しています…', 'Stopping audio capture…')
        : t('入力を終了できませんでした', 'Could not stop audio capture')}</span></h1>
    {warning && <>
      <p id="activity-idle-message">{t('しばらく音声が届いていません。', 'No audio has been detected recently.')}</p>
      <p className="activity-idle-countdown" role="timer" aria-live="off">
        {t('あと {time} で入力を終了します。', 'Audio capture stops in {time}.', { time })}
      </p>
    </>}
    {responseFailed && <p className="activity-idle-error" role="alert">
      {t('操作を反映できませんでした。もう一度お試しください。', 'Could not apply your choice. Please try again.')}
    </p>}
    {surfaceError === 'open' && <p className="activity-idle-error" role="alert">
      {t('本体を開けませんでした。もう一度お試しください。', 'Could not open the main window. Please try again.')}
    </p>}
    <div className="activity-idle-actions">
      {warning ? responseFailed ? <>
        <button type="button" className="activity-idle-primary"
          onClick={() => void respond(idle.id, response.action)}>{t('再試行', 'Retry')}</button>
        <button type="button" onClick={openMain}>{t('本体を開く', 'Open main window')}</button>
      </> : <>
        <button type="button" disabled={busy} onClick={() => void respond(idle.id, 'stop')}>
          {t('今すぐ終了', 'Stop now')}
        </button>
        <button type="button" className="activity-idle-primary" disabled={busy}
          onClick={() => void respond(idle.id, 'continue')}>{t('続ける', 'Continue')}</button>
      </> : <>
        {!stopping && <button type="button" className="activity-idle-primary" disabled={busy}
          onClick={() => void respond(idle.id, 'stop')}>{t('終了を再試行', 'Retry stop')}</button>}
        <button type="button" onClick={openMain}>{t('本体を開く', 'Open main window')}</button>
      </>}
    </div>
  </section>
}
