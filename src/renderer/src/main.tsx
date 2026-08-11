import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './style.css'

/**
 * S31-5: **最上位のエラー境界**。
 *
 * App本体(状態・IPC購読)で例外が出るとReactがツリー全体をunmountし、
 * `TTS_AUDIO`の購読ごと消える。mainは送信に成功し続ける(ttsAudioBytesは増える)ため、
 * **UIは黙って死に、AI音声だけが相手に届かなくなる**という最悪の壊れ方をする(実地2026-08-11:
 * 版ズレで `unknown channel: history:changed` が投げられ、逐次通訳が無音になった)。
 * 境界を最上位に置き、壊れても「見えて・再読み込みできる」状態にする。
 */
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary label="コクピット" onRecover={() => window.location.reload()}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
