import type { AppStatus, Lang, ListenLang, SpeakState } from '@shared/types'
import { LANG_LABEL } from '@shared/types'

const MEETING_LANGS: ListenLang[] = ['auto', 'en', 'zh', 'ja']
const MY_LANGS: Lang[] = ['ja', 'en', 'zh']

/**
 * 上部バー(v3 タップ方式)。デバイス選択は一切なし:
 * 会議音声=システム出力タップ、自分のマイク=システム既定入力と同一機へ自動追従(S7-7)。
 */
export function HeaderBar({
  status,
  meetingLang,
  myLang,
  speakPhase,
  hasTranscript,
  exporting,
  onMeetingLangChange,
  onMyLangChange,
  onToggleListen,
  onToggleLive,
  onExportMinutes,
  onResetThread,
  onOpenSettings
}: {
  status: AppStatus | null
  meetingLang: ListenLang
  myLang: Lang
  speakPhase: SpeakState['phase']
  hasTranscript: boolean
  exporting: boolean
  onMeetingLangChange: (l: ListenLang) => void
  onMyLangChange: (l: Lang) => void
  onToggleListen: () => void
  onToggleLive: () => void
  onExportMinutes: () => void
  onResetThread: () => void
  onOpenSettings: () => void
}): React.JSX.Element {
  const listening = status?.listening ?? false
  const live = speakPhase === 'live'
  // S8-10(v3): 会話中(Listen中)は任意のタイミングで切替可。逐次通訳の実行中にONすると中断して移行する
  const liveDisabled = !listening

  return (
    <header className="headerbar">
      {/* R20/S13: スレッド更新。ログ・議事録・文脈を初期化して次の会議へ切り替える特別操作なので左上に置く */}
      <button
        className="gear thread-reset"
        title="スレッド更新(発言ログ・議事録・文脈を初期化して新しい会議を開始)"
        onClick={onResetThread}
      >
        🔄
      </button>
      <span className="app-title">自動通訳くん</span>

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

      <button className={`listen-toggle ${listening ? 'on' : ''}`} onClick={onToggleListen}>
        {listening ? '■ 停止' : '● 開始'}
      </button>
      {/* R19 v3: 状態を持つ機能なのでトグルスイッチで常時ON/OFFを可視化する */}
      <button
        className={`live-switch ${live ? 'on' : ''}`}
        role="switch"
        aria-checked={live}
        disabled={liveDisabled}
        title={
          !listening
            ? '「● 開始」中のみ使えます(生声+AI訳をミックスして相手へ送出)'
            : live
              ? '同時通訳を停止して生声のみに戻す'
              : '同時通訳を開始(生声+AI訳をミックスして相手へ送出。逐次通訳の実行中なら中断して切替)'
        }
        onClick={onToggleLive}
      >
        <span className="live-switch-label">同時通訳</span>
        <span className="live-switch-track" aria-hidden="true">
          <span className="live-switch-knob" />
        </span>
        <span className="live-switch-state">{live ? 'ON' : 'OFF'}</span>
      </button>
      <button
        className="export-minutes"
        disabled={!hasTranscript || exporting}
        title="文字起こし全文+議事録を保存"
        onClick={onExportMinutes}
      >
        {exporting ? '生成中…' : '📝 議事録'}
      </button>
      {/* 診断は設定モーダル内へ移設(ツールバーはシンプルに保つ)。設定はラベル付きで大きく */}
      <button className="settings-btn" title="設定(APIキー・録音キー・診断など)" onClick={onOpenSettings}>
        ⚙ 設定
      </button>
      <span className="status">
        {status?.llmEngine && <span className="badge ok">LLM: {status.llmEngine}</span>}
        {status?.message && <span className="msg">{status.message}</span>}
      </span>
    </header>
  )
}
