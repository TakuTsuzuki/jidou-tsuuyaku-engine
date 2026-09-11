import { uiText } from '@shared/uiLanguage'
import { MeetingActivityBar } from './components/MeetingActivityBar'
import { SpeakingAssist } from './components/SpeakingAssist'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './style.css'
import { LanguagePreferencesProvider } from './language/LanguagePreferencesProvider'
import { CaptionRail } from './components/CaptionRail'
import { UiLanguageProvider, resolveUiLanguage, useUiLanguage } from './language/UiLanguageProvider'

/**
 * S31-5: **最上位のエラー境界**。
 *
 * App本体(状態・IPC購読)で例外が出るとReactがツリー全体をunmountし、購読ごと消える。
 * 旧来はここに`TTS_AUDIO`(音声再生)の購読も含まれ「UIが黙って死ぬと通訳が無音になる」
 * 最悪の壊れ方をした(実地2026-08-11: 版ズレで`unknown channel`→逐次通訳無音)。
 * S33-4bで音声経路はmain所有になり**UIクラッシュは表示だけの問題**になったが、
 * 「壊れても見えて・再読み込みできる」ための境界は表示専用として残す。
 */
const activitySurface = new URLSearchParams(window.location.search).get('surface') === 'activity'
const speakingAssistSurface = new URLSearchParams(window.location.search).get('surface') === 'speak-assist'
if (speakingAssistSurface) document.documentElement.classList.add('speaking-assist-surface')
if (activitySurface) document.documentElement.classList.add('activity-surface')
const captionSurface = new URLSearchParams(window.location.search).get('surface') === 'caption'
const systemUiLanguage = resolveUiLanguage('system', navigator.language || 'en-US')

function SurfaceContent(): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  return (
    <ErrorBoundary
      label={speakingAssistSurface ? uiLanguage.text('発話アシスト', 'Speaking Assist') : captionSurface ? uiLanguage.text('字幕', 'Captions') : uiLanguage.text('コクピット', 'Cockpit')}
      language={uiLanguage.language}
      onRecover={() => window.location.reload()}
    >
      {speakingAssistSurface ? <SpeakingAssist /> : activitySurface ? <MeetingActivityBar /> : captionSurface ? (
        <CaptionRail />
      ) : (
        <LanguagePreferencesProvider>
          <App />
        </LanguagePreferencesProvider>
      )}
    </ErrorBoundary>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary
      label={speakingAssistSurface ? uiText(systemUiLanguage, '発話アシスト', 'Speaking Assist') : activitySurface ? (uiText(systemUiLanguage, '議事録', 'Meeting capture')) : captionSurface ? (uiText(systemUiLanguage, '字幕', 'Captions')) : (uiText(systemUiLanguage, 'コクピット', 'Cockpit'))}
      language={systemUiLanguage}
      onRecover={() => window.location.reload()}
    >
      <UiLanguageProvider>
        <SurfaceContent />
      </UiLanguageProvider>
    </ErrorBoundary>
  </React.StrictMode>
)
