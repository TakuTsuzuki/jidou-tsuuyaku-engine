import { useState } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'
import './MeetingActivityBar.css'

/** The native window is visible only while meeting capture and its reminder are enabled. */
export function MeetingActivityBar(): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [failed, setFailed] = useState(false)
  const label = t('議事録中 — 本体を開く', 'Capturing — open main window')
  return <button className="meeting-activity" aria-label={label}
    title={failed ? t('クリックして再試行', 'Click to retry') : label}
    onClick={() => {
      setFailed(false)
      void window.meetingActivity?.captionOpenMain().catch(() => setFailed(true))
    }}>
    <span className="activity-orbit" aria-hidden="true" />
  </button>
}
