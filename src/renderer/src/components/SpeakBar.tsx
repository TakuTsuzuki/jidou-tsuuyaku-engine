import type { SpeakState } from '@shared/types'
import { liveKaraokeWindow, type SpeakMarker } from '@shared/playbackPosition'

/**
 * 発話ドック(v1.3 §2.5): 発話ログカラム下端の固定領域。スクロールで消えない
 * (通訳フェーズ=生声が相手に届かない区間の可視化はR19の安全要件)。
 * Fn長押し/ダブルタップ(または⌥Space)で録音 → ワンタップで翻訳・AI発話。
 * 手入力した文はドラフト欄からEnterで直接発話できる。
 * S15-2/R22-3: 発話中は文マーカー+再生位置で「いま再生中の文」をハイライトする。
 */
export function SpeakBar({
  speakState,
  draftEn,
  onDraftChange,
  routeWarning,
  onRouteWarningClick,
  speakMarkers = [],
  playingMarkerIndex = -1,
  playedBytes = 0
}: {
  speakState: SpeakState
  draftEn: string
  onDraftChange: (v: string) => void
  /** 仮想マイク未検出=AI音声が相手に届いていない */
  routeWarning?: boolean
  /** S26-8: 警告は入口(クリックでセットアップ診断へ) */
  onRouteWarningClick?: () => void
  /** S15-2: 逐次通訳の文マーカー(AI音声の文単位) */
  speakMarkers?: SpeakMarker[]
  /** いま再生中の文のindex(-1=未解決。テキスト全体を通常表示) */
  playingMarkerIndex?: number
  /** S18-1: liveストリームで再生済みの入力PCM16バイト数 */
  playedBytes?: number
}): React.JSX.Element {
  const phase = speakState.phase
  const liveKaraoke = liveKaraokeWindow(speakMarkers, playedBytes)
  return (
    <div className={`speakbar speakdock phase-${phase}`}>
      <span className="dock-chip" aria-hidden="true">
        🎙 me
      </span>
      {routeWarning && (
        <button
          className="route-warn"
          title="仮想マイクが未検出。AI音声が相手に届きません。クリックでセットアップ診断を開く"
          onClick={onRouteWarningClick}
        >
          ⚠︎ 相手に未送出
        </button>
      )}
      {phase === 'idle' && (
        <>
          <span className="ptt-hint">録音キー(⚙で変更)長押し/2回タップ か ⌥Space で話す</span>
          <input
            className="draft"
            value={draftEn}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder="ここに入力してEnterでもAIが代わりに発話します"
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
        <div className="live-status">
          <div className="live-status-head">
            {/* R19 v4: 送出は翻訳AI音声のみ(原声ミックスは廃止) */}
            <span className="phase-label speaking">🌐 同時通訳中(翻訳AI音声のみを相手へ送出中)</span>
          </div>
          {liveKaraoke.markers.length > 0 ? (
            <div className="live-karaoke-text">
              {/* 1文が表示高を超えたら古い側を隠し、最新(未送出)側を必ず見せる */}
              <div className="live-karaoke-inner">
                {liveKaraoke.markers.map((marker, i) => (
                  <span key={marker.id} className={i < liveKaraoke.playedCount ? 'karaoke-done' : 'karaoke-pending'}>
                    {marker.text}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="live-karaoke-fallback">{speakState.text}</div>
          )}
        </div>
      )}
    </div>
  )
}
