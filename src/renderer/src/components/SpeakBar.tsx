import type { PttKey, SpeakState } from '@shared/types'
import type { TranslationFeatureAvailability } from '@shared/translationGuard'
import { consecutiveStartView } from '@shared/consecutiveStart'
import { liveKaraokeWindow, type SpeakMarker } from '@shared/playbackPosition'
import { InterpretButton } from './InterpretButton'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { OTHER_LANGUAGE_SELECT_ID } from './HeaderBar'

/**
 * 発話ドック(v1.3 §2.5 / S31-1): 発話ログカラム下端の固定領域。スクロールで消えない
 * (通訳フェーズ=生声が相手に届かない区間の可視化はR19の安全要件)。
 * 左端の通訳ボタン(InterpretButton)が唯一の逐次通訳コントロールで、
 * 通訳キー・⌥Spaceはそのショートカット。手入力はドラフト欄からEnterで発話できる。
 * ドックは常設し、フェーズで見た目だけを変える(録音時だけ出現させると
 * レイアウトが動いて確定クリックの狙いが外れる)。
 * S15-2/R22-3: 発話中は文マーカー+再生位置で「いま再生中の文」をハイライトする。
 * S4-7(AP-128): 押す前に分かる「始められない理由」があれば、通訳ボタンと手入力の発話を無効にし、
 * 入力欄の位置に理由と直し方を出す(発話アシストと同じ判定 consecutiveStartView)。
 */
export function SpeakBar({
  speakState,
  draftEn,
  onDraftChange,
  pttKey,
  pttReady,
  pttFallbackReady,
  routeWarning,
  onRouteWarningClick,
  speakMarkers = [],
  playingMarkerIndex = -1,
  playedBytes = 0,
  consecutiveGuard,
  meetingActive = false
}: {
  speakState: SpeakState
  draftEn: string
  onDraftChange: (v: string) => void
  /** S31-1: 通訳キー(⚙設定)。ボタンのバッジ表示に使う */
  pttKey: PttKey
  /** S31-1: 通訳キーの監視が生きているか(false=バッジを⌥Spaceへ倒す) */
  pttReady: boolean
  pttFallbackReady?: boolean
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
  /** S4-7: 逐次通訳の開始ゲート(押す前に分かる理由)。AppStatus.consecutiveGuard */
  consecutiveGuard?: TranslationFeatureAvailability
  /** 会議(Listen)が動いているか。理由文の「録音と文字起こしは継続します」の要否 */
  meetingActive?: boolean
}): React.JSX.Element {
  const { text: t, language } = useUiLanguage()
  const phase = speakState.phase
  const liveKaraoke = liveKaraokeWindow(speakMarkers, playedBytes)
  const start = consecutiveStartView({ state: speakState, guard: consecutiveGuard, language, meetingActive })
  const blockedNotice = start.blocked ? start.notice : null
  return (
    <div className={`speakbar speakdock phase-${phase}`}>
      <InterpretButton phase={phase} pttKey={pttKey} pttReady={pttReady} pttFallbackReady={pttFallbackReady}
        disabled={start.blocked} preparing={start.preparing} blockedReason={blockedNotice?.text} />
      {routeWarning && (
        <button
          className="route-warn"
          title={t('仮想マイクが未検出。AI音声が相手に届きません。クリックでセットアップ診断を開く', 'The virtual microphone is unavailable, so the other participant cannot hear the AI voice. Open audio setup for details.')}
          onClick={onRouteWarningClick}
        >
          {t('⚠︎ 相手に未送出', '⚠︎ Not sent to participant')}
        </button>
      )}
      {phase === 'idle' && blockedNotice && (
        <span className="speak-guard" role="note">
          <span>{blockedNotice.text}</span>
          {blockedNotice.action === 'select_other_language' && (
            <button type="button" onClick={() => {
              const select = document.getElementById(OTHER_LANGUAGE_SELECT_ID)
              if (select instanceof HTMLSelectElement) { select.focus(); select.showPicker?.() }
            }}>{t('相手の言語を選ぶ', 'Choose the other language')}</button>
          )}
        </span>
      )}
      {phase === 'idle' && !blockedNotice && (
        <>
          <input
            className="draft"
            value={draftEn}
            onChange={(e) => onDraftChange(e.target.value)}
            placeholder={t('ここに入力してEnterでもAIが代わりに発話します', 'Type here and press Enter to have the AI speak for you')}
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
            {t('🔊 話す', '🔊 Speak')}
          </button>
        </>
      )}
      {phase === 'recording' && (
        <>
          <span className="rec-dot">●</span>
          <span className="live-text">{speakState.partial || t('聞いています…（もう一度タップで送出）', 'Listening… Tap again to send')}</span>
        </>
      )}
      {phase === 'translating' && (
        <>
          <span className="phase-label">{t('翻訳中', 'Translating')}</span>
          <span className="live-text">{speakState.partial || speakState.source}</span>
        </>
      )}
      {phase === 'speaking' && (
        <>
          <span className="phase-label speaking">{t('🔊 発話中（タップで中断）', '🔊 Speaking (tap to stop)')}</span>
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
            <span className="phase-label speaking">{t('🌐 同時通訳中（翻訳AI音声のみを相手へ送出中）', '🌐 Simultaneous interpretation (sending translated AI speech)')}</span>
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
