import { useEffect, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { ActivitySurfaceState } from '@shared/meetingActivity'
import { useUiLanguage } from '../language/UiLanguageProvider'
import './MeetingActivityBar.css'

export function MeetingActivityBar(): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [activity, setActivity] = useState<ActivitySurfaceState>({ active: false, level: 0, collapsed: false })
  const [stopping, setStopping] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => window.meetingActivity?.on(IPC.M2R.MEETING_ACTIVITY, value => {
    setActivity(value as ActivitySurfaceState)
  }), [])
  useEffect(() => { if (!activity.active) { setStopping(false); setFailed(false) } }, [activity.active])
  const [surfaceFailed, setSurfaceFailed] = useState(false)
  const changeCollapsed = (collapsed: boolean): void => {
    setSurfaceFailed(false)
    void window.meetingActivity?.setCollapsed(collapsed).catch(() => setSurfaceFailed(true))
  }
  if (activity.collapsed) return <button className="activity-collapsed"
    aria-label={t('議事録中 — バーを開く', 'Capturing — expand bar')}
    title={surfaceFailed ? t('クリックして再試行', 'Click to retry') : t('議事録中 — バーを開く', 'Capturing — expand bar')}
    onClick={() => changeCollapsed(false)}><span /></button>
  return <div className="meeting-activity" aria-label={t('議事録の取得状態', 'Meeting capture status')}>
    <button className="activity-collapse" disabled={stopping} aria-label={t('バーを折りたたむ', 'Collapse bar')}
      title={surfaceFailed ? t('クリックして再試行', 'Click to retry') : t('バーを折りたたむ', 'Collapse bar')}
      onClick={() => changeCollapsed(true)}><span aria-hidden="true">×</span></button>
    <span className="activity-divider" aria-hidden="true" />
    <button className="activity-open" onClick={() => void window.meetingActivity?.captionOpenMain()}
      title={t('議事録中 — 本体を開く', 'Capturing — open main window')}>
      <span className="activity-orbit" aria-hidden="true" />
      <span className="activity-status-label">{failed ? t('終了を再試行', 'Retry stop') : stopping ? t('終了中', 'Stopping') : t('議事録中', 'Capturing')}</span>
    </button>
    <div className="activity-wave" aria-hidden="true">
      {Array.from({ length: 11 }, (_, i) => <i key={i} style={{ height: 3 + activity.level * (12 + 14 * Math.sin((i + 1) * 1.7) ** 2) }} />)}
    </div>
    <span className="activity-divider" aria-hidden="true" />
    <button className="activity-stop" disabled={stopping} aria-label={t('議事録を終了', 'Stop meeting capture')}
      title={t('議事録を終了', 'Stop meeting capture')} onClick={() => {
        setStopping(true); setFailed(false)
        void window.meetingActivity?.listenStop().catch(() => { setStopping(false); setFailed(true) })
      }}><span /></button>
  </div>
}
