import type { AppStatus, SpeakState } from '@shared/types'
import { EllipsisIcon, SettingsIcon, SidebarLeftIcon, SidebarRightIcon } from './icons'
import {
  EditionHeaderStatus,
  SHOW_SHARED_BILLING_BADGE
} from '@edition/renderer'
import { HeaderLanguageControls } from './language/HeaderLanguageControls'
import { useId, useState, type RefObject } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { systemIssueText } from '@shared/uiMessages'
import { processingPresentation, type BoostAction } from '@shared/processingState'
import { interpreterPathText, type InterpreterPathView } from '@shared/interpreterPath'

/**
 * 上部ツールバー(S26-7 / DESIGN-UI-COCKPIT-V2 v1.6)。情報設計の思想:
 * - 左端=セッション操作を因果順に: 「● 開始」(最重要・先頭)→
 *   会議単位の「ブースト」→言語設定(セッションの構成)
 * - 右端=状態と補助: ステータス → 「…」オーバーフローメニュー(低頻度操作:
 *   スレッド更新/議事録書き出し/共有セーフ)→ 設定 → パネル再表示トグル
 * - 常設ボタンは最小限。絵文字アイコンは使わない(SVG=icons.tsx)。
 *   アプリ名はOSタイトルバーが表示するためツールバーには置かない
 * - パネルトグルは非表示中のみここに出る(表示中は各パネル自身の中=S26-5v3)
 */
/** AP-103: 相手言語の select は HeaderLanguageControls が id を付けて公開する */
export const OTHER_LANGUAGE_SELECT_ID = 'header-other-language'
const focusOtherLanguageSelect = (): void => {
  const select = document.getElementById(OTHER_LANGUAGE_SELECT_ID)
  if (select instanceof HTMLSelectElement) { select.focus(); select.showPicker?.() }
}

export function HeaderBar({
  status,
  speakPhase,
  sidebarVisible,
  rightVisible,
  onToggleSidebar,
  onToggleRight,
  onOpenMenu,
  onToggleListen,
  onNewNote,
  onTogglePerformance,
  onBoostReasonAction,
  onToggleSimultaneous,
  onOpenIssue,
  onOpenSettings,
  onOpenBilling,
  settingsButtonRef,
  performanceButtonRef,
  billingButtonRef,
  billingBadge,
  ticketLabel,
  interpreterPath
}: {
  status: AppStatus | null
  speakPhase: SpeakState['phase']
  /**
   * S6-14(v3): live 中に会議アプリが実際に読んでいる入力の判定。ON のスイッチを緑にしてよいのは ok(または未観測)のときだけ。
   * 生声が漏れている(raw_mic)・AI 訳が届かない(no_reader)ことを表示から隠さない
   */
  interpreterPath?: InterpreterPathView
  sidebarVisible: boolean
  rightVisible: boolean
  onToggleSidebar: () => void
  onToggleRight: () => void
  /** S26-7: 「…」オーバーフローメニューを開く(ネイティブ) */
  onOpenMenu: () => void
  onToggleListen: () => void
  /** S72-6: 開いているノートがあり停止中のときだけ表示する「新しいノート」 */
  onNewNote: () => void
  /** This meeting only; the saved default remains unchanged. */
  onTogglePerformance: () => void
  /**
   * AP-97: Boost 不可理由の横のボタン。ラベル(再接続/端末内処理へ戻す/利用時間を追加…)と同じ action を渡す。
   * 未指定なら従来どおり onTogglePerformance(入場前の導線は togglePerformance が entry から振り分ける)
   */
  onBoostReasonAction?: (action: BoostAction) => void
  /** Boost stays active; this changes only AI translated-audio delivery. */
  onToggleSimultaneous: () => void
  onOpenIssue: () => void
  onOpenSettings: () => void
  onOpenBilling: () => void
  settingsButtonRef?: RefObject<HTMLButtonElement | null>
  performanceButtonRef?: RefObject<HTMLButtonElement | null>
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  billingBadge: { label: string; accessibleName: string; tone: 'neutral' | 'healthy' | 'warning' | 'danger' }
  /** Owner 2026-09-13 door A: Boost tickets are bought from the meeting screen — a chip beside the Cloud switch. Null = Personal (nothing to buy). */
  ticketLabel: string | null
}): React.JSX.Element {
  const boostBenefitId = useId()
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const listening = status?.listening ?? false
  // S72-6: 停止中に開いているノートがあれば、開始は「再開」になり「新しいノート」を隣に出す
  const resumable = !listening && !!status?.note
  const processing = status
    ? processingPresentation(status.processingState, uiLanguage.language, status.simultaneousGuard)
    : null
  const showSimultaneousGuard = !!(processing?.simultaneousVisible && processing.simultaneousGuardAction && processing.simultaneousReason && listening)
  const livePath = speakPhase === 'live' ? interpreterPath : undefined
  const pathText = livePath ? interpreterPathText(livePath, uiLanguage.language) : null
  const simultaneousTone = speakPhase !== 'live'
    ? ''
    : livePath?.state === 'raw_mic' ? 'is-leaking' : livePath?.state === 'no_reader' ? 'is-unheard' : 'is-active'
  // S37-A1: サインインの案内はアカウント入口(サイドバー下部)だけが持つ。会議の上には重ねない
  const boostReason = processing?.boostReason?.action === 'login' ? null : processing?.boostReason ?? null
  // AP-107: ポップオーバーは本文の上に重なるので閉じられる。閉じた後も、理由が変われば再び出す
  const noticeKey = [boostReason?.message, showSimultaneousGuard ? processing?.simultaneousReason : null, pathText]
    .filter(Boolean).join('\n')
  const [dismissedNoticeKey, setDismissedNoticeKey] = useState<string | null>(null)
  // 理由が一度消えたら「閉じた」も忘れる(同じ理由の再発は新しい事象として出す)
  if (noticeKey === '' && dismissedNoticeKey !== null) setDismissedNoticeKey(null)
  const noticesOpen = noticeKey !== '' && noticeKey !== dismissedNoticeKey

  return (
    <header className="headerbar">
      {/* macOS原則: パネルを閉じるトグルはパネル自身の中。ヘッダーに出すのは閉後の再表示手段のみ */}
      {!sidebarVisible && (
        <button className="icon-btn panel-toggle panel-toggle-leading" title={t('サイドバーを表示', 'Show sidebar')} onClick={onToggleSidebar}>
          <SidebarLeftIcon />
        </button>
      )}

      {/* Start and meeting-scoped Boost are the two persistent session actions. */}
      <button
        className={`listen-toggle ${listening ? 'on' : ''}`}
        title={resumable ? t('このノートに続けて記録します', 'Continue recording into this note') : undefined}
        onClick={onToggleListen}
      >
        {listening ? t('■ 停止', '■ Stop') : resumable ? t('● 再開', '● Resume') : t('● 開始', '● Start')}
      </button>
      {resumable && (
        <button
          type="button"
          className="new-note-button"
          title={t('現在のノートを閉じて、次の開始から新しいノートに記録します', 'Close this note; the next start records into a new note')}
          onClick={onNewNote}
        >
          {t('新しいノート', 'New note')}
        </button>
      )}
      <button
        ref={performanceButtonRef}
        type="button"
        className={`performance-toggle ${processing?.boostPressed ? 'is-active' : ''} ${processing?.tone === 'warning' ? 'is-warning' : ''}`}
        aria-pressed={processing?.boostPressed ?? false}
        aria-label={t('クラウド', 'Cloud')}
        aria-describedby={!processing?.boostPressed ? boostBenefitId : undefined}
        aria-busy={processing?.boostBusy || undefined}
        title={processing?.boostDetail ?? t('処理状態を確認中', 'Checking processing status')}
        disabled={!status || processing?.boostBusy === true}
        onClick={onTogglePerformance}
      >
        <span>{t('クラウド', 'Cloud')}</span>
        {!processing?.boostPressed
          ? <small id={boostBenefitId} className="boost-benefit">{t('同時通訳も', 'Live interpreting')}</small>
          : !processing.boostReason && <small>{processing.boostDetail}</small>}
      </button>
      {ticketLabel !== null && (
        <button type="button" className="ticket-chip" data-ticket-chip onClick={onOpenBilling} title={ticketLabel ?? undefined}>{ticketLabel}</button>
      )}
      {processing?.simultaneousVisible && (
        <label className={`simultaneous-toggle ${simultaneousTone}`}>
          <span>{t('同時通訳', 'Simultaneous')}</span>
          <input
            type="checkbox"
            role="switch"
            aria-label={t('同時通訳', 'Simultaneous interpretation')}
            checked={speakPhase === 'live'}
            disabled={!listening || !processing.simultaneousEnabled}
            title={pathText ?? processing.simultaneousReason ?? t("AI訳音声を相手へ送ります。オフでもクラウドは続きます", "Send interpreted AI speech. Cloud continues when this is off.")}
            onChange={onToggleSimultaneous}
          />
          <span className="simultaneous-switch-track" aria-hidden="true"><span /></span>
        </label>
      )}
      <HeaderLanguageControls />
      {/* AP-107: 理由文は長さも有無も変わる。固定操作(開始/再開・クラウド・同時通訳・言語)の並びに置くと
          文の出入りで操作の位置が動くため、レイアウトに参加しないポップオーバーにまとめる */}
      {noticesOpen && (
        <div className="header-notices" data-header-notices>
          <button
            type="button"
            className="header-notices-close"
            aria-label={t('理由の表示を閉じる', 'Dismiss this notice')}
            onClick={() => setDismissedNoticeKey(noticeKey)}
          >×</button>
          {boostReason && (
            <span
              className={`boost-reason is-${boostReason.blocker.stage}`}
              role="status"
              aria-label={t("クラウドを使えない理由", "Why Cloud is unavailable")}
              data-boost-blocker={`${boostReason.blocker.stage}:${boostReason.blocker.reason}`}
            >
              <span title={boostReason.message}>{boostReason.message}</span>
              <button
                type="button"
                onClick={() => (onBoostReasonAction ? onBoostReasonAction(boostReason.action) : onTogglePerformance())}
              >{boostReason.actionLabel}</button>
            </span>
          )}
          {/* S6-14(v3): 同時通訳中に相手へ届いているもの。閉じてもスイッチの色は残る */}
          {pathText && livePath && (
            <span
              className={`simultaneous-path is-${livePath.state}`}
              role="alert"
              aria-label={t('相手に届いているもの', 'What the other side hears')}
              data-interpreter-path={livePath.state}
            >{pathText}</span>
          )}
          {/* AP-103: 押せない理由は hover ではなく常時見せる。言語ペア由来なら相手言語の選択へ 1 クリックで飛ぶ */}
          {showSimultaneousGuard && processing && (
            <span className="simultaneous-guard" role="note">
              <span title={processing.simultaneousReason ?? undefined}>{processing.simultaneousReason}</span>
              {processing.simultaneousGuardAction === 'select_other_language' && (
                <button type="button" onClick={focusOtherLanguageSelect}>{t('相手の言語を選ぶ', 'Choose the other language')}</button>
              )}
            </span>
          )}
        </div>
      )}

      {/* 状態表示(右寄せ) */}
      <div className="status">
        <span
          className={`header-service-state is-${processing?.tone ?? 'checking'}`}
          title={processing?.boostDetail ?? t('処理状態を確認中', 'Checking processing status')}
          role={!status || processing?.boostBusy ? 'status' : undefined}
          data-processing-state={status?.processingState.kind ?? 'checking'}
        >
          <span className="header-service-dot" aria-hidden="true" />
          <span>{processing?.status ?? t('処理状態を確認中', 'Checking processing status')}</span>
        </span>
        {SHOW_SHARED_BILLING_BADGE && (
          <button
            ref={billingButtonRef}
            className={`badge badge-link billing-header-button ${billingBadge.tone}`}
            data-billing-truthful="edition"
            aria-label={billingBadge.accessibleName}
            title={billingBadge.label === t('料金と利用状況', 'Plans & usage')
              ? t('Personal版はproviderへ直接請求されます', 'The Personal edition is billed directly by the provider')
              : billingBadge.accessibleName}
            onClick={onOpenBilling}
          >
            {billingBadge.label}
          </button>
        )}
        <EditionHeaderStatus
          status={status}
          onOpenBilling={onOpenBilling}
          billingButtonRef={billingButtonRef}
          billingBadge={billingBadge}
          billingMode={speakPhase === 'live'
            ? 'simul'
            : speakPhase === 'recording' || speakPhase === 'translating' || speakPhase === 'speaking'
              ? 'consecutive'
              : 'listen'}
        />
        {status?.systemIssue && (
          <button
            type="button"
            className="header-issue-button"
            aria-label={t('一部機能に問題があります。詳細を確認', 'Some features need attention. View details')}
            title={systemIssueText(status.systemIssue, uiLanguage.language).summary}
            onClick={onOpenIssue}
          >
            <span aria-hidden="true">!</span>
            <span>{t('問題があります', 'Needs attention')}</span>
          </button>
        )}
      </div>

      <button
        className={`icon-btn header-overflow-button ${status?.recordingEnabled || speakPhase === 'live' ? 'has-active-mode' : ''}`}
        title={`${t('その他の操作', 'More actions')}${status?.recordingEnabled ? t('（音声保存中）', ' (recording audio)') : ''}${speakPhase === 'live' ? t('（同時通訳中）', ' (simultaneous interpretation active)') : ''}`}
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
        aria-label={t('設定', 'Settings')}
        title={t('設定(APIキー・通訳キー・デバイス状態など)', 'Settings (account, languages, audio, and privacy)')}
        onClick={onOpenSettings}
      >
        <SettingsIcon />
      </button>
      {!rightVisible && (
        <button className="icon-btn panel-toggle panel-toggle-trailing" title={t('議事録パネルを表示', 'Show minutes panel')} onClick={onToggleRight}>
          <SidebarRightIcon />
        </button>
      )}
    </header>
  )
}
