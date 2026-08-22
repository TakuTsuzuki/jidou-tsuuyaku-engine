import type { AppStatus, Lang, ListenLang, SpeakState } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'
import { EllipsisIcon, SidebarLeftIcon, SidebarRightIcon } from './icons'
import { EditionHeaderStatus } from '@edition/renderer'
import { useOptionalLanguage } from '../language/LanguageProvider'
import { HeaderLanguageControls } from './language/HeaderLanguageControls'
import type { RefObject } from 'react'
import { SttRecoveryBanner } from './SttRecoveryBanner'
import { whisperModelPresentation } from '@shared/whisperModelStatus'

const MEETING_LANGS: ListenLang[] = ['auto', 'en', 'zh', 'ja', 'ko']
const MY_LANGS: Lang[] = ['ja', 'en', 'zh', 'ko']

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
  meetingLang,
  myLang,
  speakPhase,
  sidebarVisible,
  rightVisible,
  onToggleSidebar,
  onToggleRight,
  onOpenMenu,
  onMeetingLangChange,
  onMyLangChange,
  onToggleListen,
  onToggleLive,
  onOpenSettings,
  onOpenApiSettings,
  onOpenBilling,
  onRetryWhisperModel,
  billingButtonRef,
  billingBadge
}: {
  status: AppStatus | null
  meetingLang: ListenLang
  myLang: Lang
  speakPhase: SpeakState['phase']
  sidebarVisible: boolean
  rightVisible: boolean
  onToggleSidebar: () => void
  onToggleRight: () => void
  /** S26-7: 「…」オーバーフローメニューを開く(ネイティブ) */
  onOpenMenu: () => void
  onMeetingLangChange: (l: ListenLang) => void
  onMyLangChange: (l: Lang) => void
  onToggleListen: () => void
  onToggleLive: () => void
  onOpenSettings: () => void
  /** S26-8: クリッカブルステータス(LLMバッジ→設定のAPIキー節へ) */
  onOpenApiSettings: () => void
  onOpenBilling: () => void
  onRetryWhisperModel?: () => void
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  billingBadge: { label: string; accessibleName: string; tone: 'neutral' | 'healthy' | 'warning' | 'danger' }
}): React.JSX.Element {
  const listening = status?.listening ?? false
  const live = speakPhase === 'live'
  // S30-6: 同時通訳はクラウド専用(ローカルでは性能が出ないため提供しない)
  const localMode = status?.processingMode === 'local'
  // S32-2: クラウド非活性(オフライン/キー未設定)。STTはwhisper縮退・同時通訳は不可
  const cloudDown = status?.cloudActive === false
  // S8-10(v3): 会話中(Listen中)は任意のタイミングで切替可。逐次通訳の実行中にONすると中断して移行する
  const liveDisabled = !listening || localMode || cloudDown
  const language = useOptionalLanguage()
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

      {/* R19 v4: トグルスイッチ=同時通訳。ONの間は翻訳AI音声のみが相手へ届く(原声ミックスは廃止) */}
      <button
        className={`live-switch ${live ? 'on' : ''}`}
        role="switch"
        aria-checked={live}
        disabled={liveDisabled}
        title={
          cloudDown
            ? '同時通訳はクラウド接続が必要です。インターネット接続とAPIキー(⚙設定)をご確認ください'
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
      {cloudDown && (
        <button
          className="badge badge-link mode-note"
          title="インターネット接続を確認できないか、APIキーが未設定です。クラウド機能(高品質STT・同時通訳)を停止し、ローカルwhisperで縮退中。回復すると自動で復帰します。クリックで設定へ"
          onClick={onOpenApiSettings}
        >
          クラウドなし
        </button>
      )}
      {/* S31-2: 無効の理由を常時見せる。ツールチップはホバーしないと読めない */}
      {localMode && !cloudDown && (
        <button
          className="badge badge-link mode-note"
          title="同時通訳はクラウド(ハイパフォーマンス)モードでのみ動きます。クリックで処理モード設定へ"
          onClick={onOpenApiSettings}
        >
          クラウド専用
        </button>
      )}

      {language && language.snapshot.preferredPair && language.snapshot.preferredMode ? (
        <HeaderLanguageControls
          catalog={language.catalog}
          profile={language.snapshot.profile}
          languageIds={language.catalog.listed
            .map((item) => item.id)
            .filter((id) => language.snapshot.profile.enabledLanguages.includes(id) || language.snapshot.pinnedActiveLanguages.includes(id))}
          current={language.snapshot.committed
            ? { ...language.snapshot.committed.pair, mode: language.snapshot.committed.mode }
            : { ...language.snapshot.preferredPair, mode: language.snapshot.preferredMode }}
          pending={language.snapshot.pending ? { ...language.snapshot.pending.pair, mode: language.snapshot.pending.mode } : null}
          statusMessage={language.snapshot.pendingMessage}
          expectedSnapshotRevision={language.snapshot.snapshotRevision}
          onApply={(command) => language.command({
            kind: 'change_active_capability',
            expectedSnapshotRevision: command.expectedSnapshotRevision,
            pair: { myLanguage: command.myLanguage, meetingLanguage: command.meetingLanguage },
            mode: command.mode
          }).then(() => undefined)}
        />
      ) : <>
      <fieldset className="side-group">
        <legend>相手の言語</legend>
        <select
          value={meetingLang}
          title="相手が話す言語(明示指定時は認識言語を固定。自動判定は日英中以外の確定を除外)"
          onChange={(e) => onMeetingLangChange(e.target.value as ListenLang)}
        >
          {MEETING_LANGS.map((l) => (
            <option key={l} value={l}>
              {LANG_LABEL[l]}
            </option>
          ))}
        </select>
      </fieldset>

      <fieldset className="side-group">
        <legend>自分の言語</legend>
        <select
          value={myLang}
          title="自分が話す言語(字幕の翻訳先でもある。マイクはシステム既定と同じ実機へ自動追従)"
          onChange={(e) => onMyLangChange(e.target.value as Lang)}
        >
          {MY_LANGS.map((l) => (
            <option key={l} value={l}>
              {LANG_LABEL[l]}
            </option>
          ))}
        </select>
      </fieldset>
      </>}

      {/* 状態表示(右寄せ) */}
      <span className="status">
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
        <EditionHeaderStatus />
        {/* S26-8: 状態表示は入口(クリックで設定のAPIキー節へ) */}
        {/* S29-1: モデル名でなく「選ぶ理由」を出す(判定は実プロバイダ=llmLocal)。
            llmLocal不明かつtranslatorReady=trueは版ズレ・切替中の過渡状態なので
            「未設定」と断定せず非表示(誤った警告・誤ったセキュア表示の両方を防ぐ) */}
        {status && (status.llmLocal !== undefined || !status.translatorReady) && (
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
      <button className="settings-btn" title="設定(APIキー・通訳キー・デバイス状態など)" onClick={onOpenSettings}>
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
