import type { AppStatus, Lang, ListenLang } from '@shared/types'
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
  hasTranscript,
  exporting,
  onMeetingLangChange,
  onMyLangChange,
  onToggleListen,
  onExportMinutes,
  onOpenSettings,
  onOpenGuide
}: {
  status: AppStatus | null
  meetingLang: ListenLang
  myLang: Lang
  hasTranscript: boolean
  exporting: boolean
  onMeetingLangChange: (l: ListenLang) => void
  onMyLangChange: (l: Lang) => void
  onToggleListen: () => void
  onExportMinutes: () => void
  onOpenSettings: () => void
  onOpenGuide: () => void
}): React.JSX.Element {
  const listening = status?.listening ?? false

  return (
    <header className="headerbar">
      <span className="app-title">自動通訳くん</span>

      <fieldset className="side-group">
        <legend>相手の言語</legend>
        <select
          value={meetingLang}
          disabled={listening}
          title="相手が話す言語(Speak・Copilotの出力言語。聞き取り自体は常に自動判定。会議音声はシステム音声から自動取得)"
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
          disabled={listening}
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
      <button
        className="export-minutes"
        disabled={!hasTranscript || exporting}
        title="文字起こし全文+議事録を保存"
        onClick={onExportMinutes}
      >
        {exporting ? '生成中…' : '📝 議事録'}
      </button>
      <button className="gear" title="セットアップ・診断" onClick={onOpenGuide}>
        🩺
      </button>
      <button className="gear" title="設定(APIキー等)" onClick={onOpenSettings}>
        ⚙
      </button>
      <span className="status">
        {status?.llmEngine && <span className="badge ok">LLM: {status.llmEngine}</span>}
        {status?.message && <span className="msg">{status.message}</span>}
      </span>
    </header>
  )
}
