import { useEffect, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { MeetingActivity } from '@shared/meetingActivity'
import { useUiLanguage } from '../language/UiLanguageProvider'
import './MeetingActivityBar.css'

export function MeetingActivityBar(): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [activity, setActivity] = useState<MeetingActivity>({ active: false, level: 0 })
  const [stopping, setStopping] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => window.meetingActivity?.on(IPC.M2R.MEETING_ACTIVITY, value => {
    setActivity(value as MeetingActivity)
  }), [])
  useEffect(() => { if (!activity.active) { setStopping(false); setFailed(false) } }, [activity.active])
  return <div className="meeting-activity" aria-label={t('議事録の取得状態', 'Meeting capture status')}>
    <button className="activity-open" onClick={() => void window.meetingActivity?.captionOpenMain()}
      title={t('本体を開く', 'Open main window')}>
      <span className="activity-dot" />
      <span>{failed ? t('終了を再試行', 'Retry stop') : stopping ? t('終了中', 'Stopping') : t('議事録中', 'Capturing')}</span>
    </button>
    <div className="activity-wave" aria-hidden="true">
      {Array.from({ length: 11 }, (_, i) => <i key={i} style={{ height: 3 + activity.level * (12 + 14 * Math.sin((i + 1) * 1.7) ** 2) }} />)}
    </div>
    <button className="activity-stop" disabled={stopping} aria-label={t('議事録を終了', 'Stop meeting capture')}
      title={t('議事録を終了', 'Stop meeting capture')} onClick={() => {
        setStopping(true); setFailed(false)
        void window.meetingActivity?.listenStop().catch(() => { setStopping(false); setFailed(true) })
      }}><span /></button>
  </div>
}
