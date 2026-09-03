import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './style.css'
import { LanguagePreferencesProvider } from './language/LanguagePreferencesProvider'
import { CaptionRail } from './components/CaptionRail'

/**
 * S31-5: **最上位のエラー境界**。
 *
 * App本体(状態・IPC購読)で例外が出るとReactがツリー全体をunmountし、購読ごと消える。
 * 旧来はここに`TTS_AUDIO`(音声再生)の購読も含まれ「UIが黙って死ぬと通訳が無音になる」
 * 最悪の壊れ方をした(実地2026-08-11: 版ズレで`unknown channel`→逐次通訳無音)。
 * S33-4bで音声経路はmain所有になり**UIクラッシュは表示だけの問題**になったが、
 * 「壊れても見えて・再読み込みできる」ための境界は表示専用として残す。
 */
const captionSurface = new URLSearchParams(window.location.search).get('surface') === 'caption'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary label={captionSurface ? '字幕' : 'コクピット'} onRecover={() => window.location.reload()}>
      {captionSurface ? (
        <CaptionRail />
      ) : (
        <LanguagePreferencesProvider>
          <App />
        </LanguagePreferencesProvider>
      )}
    </ErrorBoundary>
  </React.StrictMode>
)
