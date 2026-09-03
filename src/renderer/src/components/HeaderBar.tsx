import type { AppStatus, SpeakState } from '@shared/types'
import { EllipsisIcon, SettingsIcon, SidebarLeftIcon, SidebarRightIcon } from './icons'
import {
  EditionHeaderStatus,
  SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE,
  SHOW_SHARED_BILLING_BADGE
} from '@edition/renderer'
import { HeaderLanguageControls } from './language/HeaderLanguageControls'
import type { RefObject } from 'react'
import { SttRecoveryBanner } from './SttRecoveryBanner'
import { whisperModelPresentation } from '@shared/whisperModelStatus'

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
  onOpenSettings,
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
  onOpenSettings: () => void
  onOpenBilling: () => void
  onRetryWhisperModel?: () => void
  settingsButtonRef?: RefObject<HTMLButtonElement | null>
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  billingBadge: { label: string; accessibleName: string; tone: 'neutral' | 'healthy' | 'warning' | 'danger' }
}): React.JSX.Element {
  const listening = status?.listening ?? false
  // S30-6: 同時通訳はクラウド専用(ローカルでは性能が出ないため提供しない)
  const localMode = status?.processingMode === 'local'
  // S32-2: クラウド非活性(オフライン/キー未設定)。STTはwhisper縮退・同時通訳は不可
  const cloudDown = status?.cloudActive === false
  const whisperPresentation = status?.whisperModelState
    ? whisperModelPresentation(status.whisperModelState)
    : null
  const genericServiceMode = !status
    ? 'checking'
    : cloudDown || localMode
      ? 'local'
      : 'cloud'
  const genericServiceLabel = genericServiceMode === 'checking'
    ? '処理状態を確認中'
    : genericServiceMode === 'cloud'
      ? 'クラウド処理'
      : 'ローカル処理'

  return (
    <header className="headerbar">
      {/* macOS原則: パネルを閉じるトグルはパネル自身の中。ヘッダーに出すのは閉後の再表示手段のみ */}
      {!sidebarVisible && (
        <button className="icon-btn panel-toggle panel-toggle-leading" title="サイドバーを表示" onClick={onToggleSidebar}>
          <SidebarLeftIcon />
        </button>
      )}

      {/* The only persistent session action. Optional modes live in the native overflow. */}
      <button className={`listen-toggle ${listening ? 'on' : ''}`} onClick={onToggleListen}>
        {listening ? '■ 停止' : '● 開始'}
      </button>
      <HeaderLanguageControls />

      {/* 状態表示(右寄せ) */}
      <div className="status">
        {/* Personalのprovider/modeもbackend状態ごとのbadgeに分割せず、1つのplain stateへ統合 */}
        {SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE && (
          <span
            className={`header-service-state is-${genericServiceMode}`}
            title={cloudDown
              ? 'クラウド接続を利用できないためローカルで処理しています。'
              : genericServiceMode === 'cloud'
                ? 'クラウドで処理しています。'
                : 'ローカルで処理しています。同時通訳はクラウドモード専用です。'}
          >
            <span className="header-service-dot" aria-hidden="true" />
            <span>{genericServiceLabel}</span>
          </span>
        )}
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
        {whisperPresentation?.message ? (
          <SttRecoveryBanner
            presentation={whisperPresentation}
            onRetry={onRetryWhisperModel ?? (() => undefined)}
          />
        ) : status?.message ? <span className="msg">{status.message}</span> : null}
      </div>

      <button
        className={`icon-btn header-overflow-button ${status?.recordingEnabled || speakPhase === 'live' ? 'has-active-mode' : ''}`}
        title={`その他の操作${status?.recordingEnabled ? '（音声保存中）' : ''}${speakPhase === 'live' ? '（同時通訳中）' : ''}`}
        onClick={onOpenMenu}
      >
        <EllipsisIcon />
        {(status?.recordingEnabled || speakPhase === 'live') && (
          <span
            className={`active-mode-indicator ${status?.recordingEnabled ? 'is-recording' : 'is-live'}`}
            aria-hidden="true"
          />
        )}
      </button>
      <button
        ref={settingsButtonRef}
        className="settings-btn"
        aria-label="設定"
        title="設定(APIキー・通訳キー・デバイス状態など)"
        onClick={onOpenSettings}
      >
        <SettingsIcon />
      </button>
      {!rightVisible && (
        <button className="icon-btn panel-toggle panel-toggle-trailing" title="議事録パネルを表示" onClick={onToggleRight}>
          <SidebarRightIcon />
        </button>
      )}
    </header>
  )
}
