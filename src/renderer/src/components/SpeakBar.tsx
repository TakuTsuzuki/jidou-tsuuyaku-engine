import type { SpeakState } from '@shared/types'
import type { SpeakMarker } from '@shared/playbackPosition'

/**
 * Speakバー: Fn長押し/ダブルタップ(または⌥Space)で録音 → ワンタップで翻訳・AI発話。
 * 手入力・Copilot選択文はドラフト欄からEnterで直接発話できる。
 * S15-2/R22-3: 発話中は文マーカー+再生位置で「いま再生中の文」をハイライトする。
 */
export function SpeakBar({
  speakState,
  draftEn,
  onDraftChange,
  routeWarning,
  speakMarkers = [],
  playingMarkerIndex = -1
}: {
  speakState: SpeakState
  draftEn: string
  onDraftChange: (v: string) => void
  /** 仮想マイク(BlackHole 16ch)未検出=AI音声が相手に届いていない */
  routeWarning?: boolean
  /** S15-2: 逐次通訳の文マーカー(AI音声の文単位) */
  speakMarkers?: SpeakMarker[]
  /** いま再生中の文のindex(-1=未解決。テキスト全体を通常表示) */
  playingMarkerIndex?: number
}): React.JSX.Element {
  const phase = speakState.phase
  return (
    <footer className={`speakbar phase-${phase}`}>
      {routeWarning && (
        <span className="route-warn" title="BlackHole 16chが未検出。会議アプリのマイクに設定するまでAI音声は相手に届きません">
          ⚠︎ 相手に未送出
        </span>
      )}
      {phase === 'idle' && (
        <>
          <span className="ptt-hint">録音キー(⚙で変更)長押し/2回タップ か ⌥Space で話す</span>
          <input
            className="draft"
            value={draftEn}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder="ここに入力してEnterでもAIが代わりに発話します(Copilotをクリックでも入る)"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draftEn) {
                void window.cockpit?.speakCommit(draftEn)
                onDraftChange('')
              }
              if (e.key === 'Escape') onDraftChange('')
            }}
          />
          <button
            className="send"
            disabled={!draftEn}
            onClick={() => {
              void window.cockpit?.speakCommit(draftEn)
              onDraftChange('')
            }}
          >
            🔊 話す
          </button>
        </>
      )}
      {phase === 'recording' && (
        <>
          <span className="rec-dot">●</span>
          <span className="live-text">{speakState.partial || '聞いています…(もう一度タップで送出)'}</span>
        </>
      )}
      {phase === 'translating' && (
        <>
          <span className="phase-label">翻訳中</span>
          <span className="live-text">{speakState.partial || speakState.source}</span>
        </>
      )}
      {phase === 'speaking' && (
        <>
          <span className="phase-label speaking">🔊 発話中(タップで中断)</span>
          {speakMarkers.length > 0 && playingMarkerIndex >= 0 ? (
            <span className="live-text">
              {speakMarkers.map((marker, i) => (
                <span
                  key={marker.id}
                  className={i === playingMarkerIndex ? 'spoken-now' : i < playingMarkerIndex ? 'spoken-done' : 'spoken-pending'}
                >
                  {marker.text}{' '}
                </span>
              ))}
            </span>
          ) : (
            <span className="live-text">{speakState.text}</span>
          )}
        </>
      )}
      {phase === 'live' && (
        <>
          <span className="phase-label speaking">🌐 同時通訳中(原声+AI訳を相手へ送出中)</span>
          <span className="live-text">{speakState.text}</span>
        </>
      )}
    </footer>
  )
}
