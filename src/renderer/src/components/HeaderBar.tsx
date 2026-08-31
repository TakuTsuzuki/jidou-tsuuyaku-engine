import type { AppStatus, SpeakState } from '@shared/types'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'
import { EllipsisIcon, SidebarLeftIcon, SidebarRightIcon } from './icons'
import {
  EditionHeaderStatus,
  EDITION_CLOUD_UNAVAILABLE_TITLE,
  SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE,
  SHOW_GENERIC_LLM_TIER_BADGE,
  SHOW_SHARED_BILLING_BADGE
} from '@edition/renderer'
import { HeaderLanguageControls } from './language/HeaderLanguageControls'
import type { RefObject } from 'react'
import { SttRecoveryBanner } from './SttRecoveryBanner'
import { whisperModelPresentation } from '@shared/whisperModelStatus'
import { LOCAL_MEETING_RETENTION_DISCLOSURE_JA } from '@shared/retention'

/**
 * 上部ツールバー(S26-7 / DESIGN-UI-COCKPIT-V2 v1.6)。情報設計の思想:
 * - 左端=セッション操作を因果順に: 「● 開始」(最重要・先頭)→「同時通訳」
 *   (開始中のみ意味を持つ)→ 言語設定(セッションの構成)
 * - 右端=状態と補助: ステータス → 「…」オーバーフローメニュー(低頻度操作:
 *   スレッド更新/議事録書き出し/共有セーフ)→ 設定 → パネル再表示トグル
 * - 常設ボタンは最小限。絵文字アイコンは使わない(SVG=icons.tsx)。
 *   アプリ名はOSタイトルバーが表示するためツールバーには置かない
 * - パネルトグルは非表示中のみここに出る(表示中は各パネル自身の中=S26-5v3)
 */
export function HeaderBar({
  status,
  speakPhase,
  sidebarVisible,
  rightVisible,
  onToggleSidebar,
  onToggleRight,
  onOpenMenu,
  onToggleListen,
  onToggleRecording,
  onToggleLive,
  onOpenSettings,
  onOpenApiSettings,
  onOpenBilling,
  onRetryWhisperModel,
  settingsButtonRef,
  billingButtonRef,
  billingBadge
}: {
  status: AppStatus | null
  speakPhase: SpeakState['phase']
  sidebarVisible: boolean
  rightVisible: boolean
  onToggleSidebar: () => void
  onToggleRight: () => void
  /** S26-7: 「…」オーバーフローメニューを開く(ネイティブ) */
  onOpenMenu: () => void
  onToggleListen: () => void
  /** S47: 録音(音声の永続保存)のセッション単位オプトイン。既定オフ */
  onToggleRecording: () => void
  onToggleLive: () => void
  onOpenSettings: () => void
  /** S26-8: クリッカブルステータス(LLMバッジ→設定のAPIキー節へ) */
  onOpenApiSettings: () => void
  onOpenBilling: () => void
  onRetryWhisperModel?: () => void
  settingsButtonRef?: RefObject<HTMLButtonElement | null>
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  billingBadge: { label: string; accessibleName: string; tone: 'neutral' | 'healthy' | 'warning' | 'danger' }
}): React.JSX.Element {
  const listening = status?.listening ?? false
  const recording = status?.recordingEnabled ?? false
  const live = speakPhase === 'live'
  // S30-6: 同時通訳はクラウド専用(ローカルでは性能が出ないため提供しない)
  const localMode = status?.processingMode === 'local'
  // S32-2: クラウド非活性(オフライン/キー未設定)。STTはwhisper縮退・同時通訳は不可
  const cloudDown = status?.cloudActive === false
  // S8-10(v3): 会話中(Listen中)は任意のタイミングで切替可。逐次通訳の実行中にONすると中断して移行する
  const liveDisabled = !listening || localMode || cloudDown
  const whisperPresentation = status?.whisperModelState
    ? whisperModelPresentation(status.whisperModelState)
    : null

  return (
    <header className="headerbar">
      {/* macOS原則: パネルを閉じるトグルはパネル自身の中。ヘッダーに出すのは閉後の再表示手段のみ */}
      {!sidebarVisible && (
        <button className="icon-btn panel-toggle" title="サイドバーを表示" onClick={onToggleSidebar}>
          <SidebarLeftIcon />
        </button>
      )}

      {/* セッション操作(左→右が因果順): 開始 → 同時通訳 → 言語 */}
      <button className={`listen-toggle ${listening ? 'on' : ''}`} onClick={onToggleListen}>
        {listening ? '■ 停止' : '● 開始'}
      </button>

      {/* S47: 録音は既定オフの明示オプトイン(基本形=文字起こし・議事録アプリ)。
          相手の許可を得てオンにしたセッションだけ音声が残る。停止で毎回オフへ戻る */}
      <button
        className={`live-switch rec-switch ${recording ? 'on' : ''}`}
        role="switch"
        aria-checked={recording}
        title={
          recording
            ? `録音をオフにする(以後の音声は保存されません。ここまでに録音した分は残ります)。${LOCAL_MEETING_RETENTION_DISCLOSURE_JA}`
            : `録音は既定でオフです。この会議の音声を残す場合は、相手の許可を得てからオンにしてください(オンにした時点から録音)。${LOCAL_MEETING_RETENTION_DISCLOSURE_JA}`
        }
        onClick={onToggleRecording}
      >
        <span className="live-switch-label">録音</span>
        <span className="live-switch-track" aria-hidden="true">
          <span className="live-switch-knob" />
        </span>
        <span className="live-switch-state">{recording ? 'ON' : 'OFF'}</span>
      </button>

      {/* R19 v4: トグルスイッチ=同時通訳。ONの間は翻訳AI音声のみが相手へ届く(原声ミックスは廃止) */}
      <button
        className={`live-switch ${live ? 'on' : ''}`}
        role="switch"
        aria-checked={live}
        disabled={liveDisabled}
        title={
          cloudDown
            ? EDITION_CLOUD_UNAVAILABLE_TITLE
            : localMode
            ? '同時通訳はクラウド(ハイパフォーマンス)モード専用です(⚙設定で切替)。ローカルでは逐次通訳(通訳キー)をご利用ください'
            : !listening
              ? '「● 開始」中のみ使えます(ONの間、翻訳AI音声のみを相手へ送出)'
              : live
                ? '同時通訳を停止して生声のみに戻す'
                : '同時通訳を開始(翻訳AI音声のみを相手へ送出。生声を届けたい時はOFF。逐次通訳の実行中なら中断して切替)'
        }
        onClick={onToggleLive}
      >
        <span className="live-switch-label">同時通訳</span>
        <span className="live-switch-track" aria-hidden="true">
          <span className="live-switch-knob" />
        </span>
        <span className="live-switch-state">{live ? 'ON' : 'OFF'}</span>
      </button>
      {/* S32-2: クラウド非活性は常時可視化(S31-2と同型のクリッカブルバッジ)。
          この間はSTTがローカルwhisperへ縮退し、同時通訳は使えない */}
      {SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE && cloudDown && (
        <button
          className="badge badge-link mode-note"
          title="インターネット接続を確認できないか、APIキーが未設定です。クラウド機能(高品質STT・同時通訳)を停止し、ローカルwhisperで縮退中。回復すると自動で復帰します。クリックで設定へ"
          onClick={onOpenApiSettings}
        >
          クラウドなし
        </button>
      )}
      {/* S31-2: 無効の理由を常時見せる。ツールチップはホバーしないと読めない */}
      {SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE && localMode && !cloudDown && (
        <button
          className="badge badge-link mode-note"
          title="同時通訳はクラウド(ハイパフォーマンス)モードでのみ動きます。クリックで処理モード設定へ"
          onClick={onOpenApiSettings}
        >
          クラウド専用
        </button>
      )}

      <HeaderLanguageControls />

      {/* 状態表示(右寄せ) */}
      <span className="status">
        {SHOW_SHARED_BILLING_BADGE && (
          <button
            ref={billingButtonRef}
            className={`badge badge-link billing-header-button ${billingBadge.tone}`}
            data-billing-truthful="edition"
            aria-label={billingBadge.accessibleName}
            title={billingBadge.label === '料金と利用状況' ? 'Personal版はproviderへ直接請求' : billingBadge.accessibleName}
            onClick={onOpenBilling}
          >
            {billingBadge.label}
          </button>
        )}
        <EditionHeaderStatus
          status={status}
          onOpenBilling={onOpenBilling}
          billingButtonRef={billingButtonRef}
        />
        {/* S26-8: 状態表示は入口(クリックで設定のAPIキー節へ) */}
        {/* S29-1: モデル名でなく「選ぶ理由」を出す(判定は実プロバイダ=llmLocal)。
            llmLocal不明かつtranslatorReady=trueは版ズレ・切替中の過渡状態なので
            「未設定」と断定せず非表示(誤った警告・誤ったセキュア表示の両方を防ぐ) */}
        {SHOW_GENERIC_LLM_TIER_BADGE && status &&
          (status.llmLocal !== undefined || !status.translatorReady) && (
          <button
            className={`badge badge-link ${status.llmLocal === false ? 'cloud' : 'ok'}`}
            title={`${LLM_TIER_LABEL[llmTier(status.llmLocal)].note}。クリックで処理モード設定へ`}
            onClick={onOpenApiSettings}
          >
            {LLM_TIER_LABEL[llmTier(status.llmLocal)].badge}
          </button>
        )}
        {whisperPresentation?.message ? (
          <SttRecoveryBanner
            presentation={whisperPresentation}
            onRetry={onRetryWhisperModel ?? (() => undefined)}
          />
        ) : status?.message ? <span className="msg">{status.message}</span> : null}
      </span>

      <button
        className="icon-btn"
        title="その他の操作(スレッド更新・議事録の書き出し)"
        onClick={onOpenMenu}
      >
        <EllipsisIcon />
      </button>
      <button ref={settingsButtonRef} className="settings-btn" title="設定(APIキー・通訳キー・デバイス状態など)" onClick={onOpenSettings}>
        ⚙ 設定
      </button>
      {!rightVisible && (
        <button className="icon-btn panel-toggle" title="議事録パネルを表示" onClick={onToggleRight}>
          <SidebarRightIcon />
        </button>
      )}
    </header>
  )
}
