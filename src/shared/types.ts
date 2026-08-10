import { DEFAULT_UI_LAYOUT, type UiLayout } from './cockpitLayout'

/** 対応言語(日英中) */
export type Lang = 'ja' | 'en' | 'zh'
/** 聞き取り言語の指定('auto'は自動判定) */
export type ListenLang = Lang | 'auto'

/** S20: 翻訳・議事録・通訳音声の処理先。 */
export type ProcessingMode = 'cloud' | 'local'

/** S20-12: rendererへ公開するローカル資産状態。URL・保存先はmainから出さない。 */
export interface LocalModelItemStatus {
  id: string
  label: string
  bytes: number
  present: boolean
}

/** S20-12: 1ファイルの取得進捗。失敗時はerrorを持ち、途中の.partは保持される。 */
export interface LocalModelsProgress {
  itemId: string
  receivedBytes?: number
  totalBytes?: number
  error?: string
}

/** S20-12/S20-14: ローカル資産と取得処理のスナップショット。 */
export interface LocalModelsStatus {
  items: LocalModelItemStatus[]
  ready: boolean
  fetching: boolean
  progress?: LocalModelsProgress
  llamaServerPresent: boolean
  kokoroReady: boolean
}

export const LANG_LABEL: Record<ListenLang, string> = {
  ja: '日本語',
  en: 'English',
  zh: '中文',
  auto: '自動判定'
}

/** Listen開始時のオプション(UIの言語選択から渡す) */
export interface ListenOptions {
  /** 会議(相手)の言語 */
  meetingLang: ListenLang
  /** 自分の言語(字幕の翻訳先) */
  myLang: Lang
}

/** 確定/途中経過の transcript 1区切り */
export interface TranscriptSegment {
  id: string
  speaker: string // "S1" | "S2" | "me" など
  /** 原文の言語(STTの自動判定結果) */
  lang: ListenLang
  /** 原文(検出言語のまま) */
  text: string
  /** 言語別の訳。日英併記ビューのため、原文以外の日・英は常に生成される */
  translations?: Partial<Record<Lang, string>>
  isFinal: boolean
  startMs: number
  endMs?: number
}

/** 発言ログの表示モード(4ボタン切替。既定は併記=原文+訳) */
export type TranscriptView = 'both' | 'original' | 'meeting' | 'mine'

/**
 * Speakバーの状態遷移。逐次通訳はPTTでidle→recording→translating/speaking→idle、
 * 同時通訳はListenと連動してidle↔live(PTTは使わない)。
 */
export type SpeakState =
  | { phase: 'idle' }
  | { phase: 'recording'; partial: string } // 録音中(自言語のpartial表示)
  | { phase: 'translating'; source: string; partial: string } // Rewriter生成中
  | { phase: 'speaking'; text: string } // TTS送出中
  | { phase: 'live'; text: string } // 同時通訳中(最新の出力transcript)

/** PTT(録音操作)に使うキー。長押し/2回タップ判定はどのキーでも同じ */
export type PttKey = 'fn' | 'rcmd' | 'ropt' | 'rctrl' | 'none'

export const PTT_KEY_LABEL: Record<PttKey, string> = {
  fn: 'Fn(地球儀)キー',
  rcmd: '右 ⌘ Command',
  ropt: '右 ⌥ Option',
  rctrl: '右 ⌃ Control',
  none: '使わない(⌥Spaceのみ)'
}

/** R12: 会議ブリーフ(議題・参加者・自分の役割・用語集)。翻訳文脈と議事録に使う */
export interface MeetingBrief {
  agenda: string
  participants: string
  myRole: string
  glossary: Array<{ term: string; translation: string }>
}

/** GUI設定(userData/settings.jsonに保存。APIキー含めすべてGUIで完結) */
export interface UserSettings {
  openaiApiKey: string
  /** S20: cloud=OpenAI優先、local=端末内のllama.cpp/sayで完結 */
  processingMode: ProcessingMode
  /** 録音操作の登録キー(要 入力監視権限)。⌥Spaceトグルは常に併用可 */
  pttKey: PttKey
  /** 会議言語・自分の言語(前回選択を記憶) */
  meetingLang: ListenLang
  myLang: Lang
  /** 議事録の保存先フォルダ(空なら初回エクスポート時に選択→記憶) */
  minutesFolder: string
  /** R12: 会議ブリーフ(議題・参加者・用語集)。翻訳文脈・議事録タイトルに使う */
  meetingBrief: MeetingBrief
  /** S22: 画面共有・録画にコクピットを映さない(BrowserWindow.setContentProtection) */
  screenShareProtection: boolean
  /** S26-5: 3カラムのレイアウト状態(スプリッタ幅・折りたたみ)。再起動を跨いで復元 */
  uiLayout: UiLayout
}

export const DEFAULT_SETTINGS: UserSettings = {
  openaiApiKey: '',
  processingMode: 'cloud',
  pttKey: 'fn',
  meetingLang: 'auto',
  myLang: 'ja',
  minutesFolder: '',
  meetingBrief: { agenda: '', participants: '', myRole: '', glossary: [] },
  screenShareProtection: true,
  uiLayout: DEFAULT_UI_LAYOUT
}

/** SETTINGS_SETへ渡す差分。含まれたキーだけ更新する(APIキーは空文字で削除) */
export type SettingsPatch = Partial<UserSettings>

/**
 * rendererへ返す設定ビュー。APIキーの実値はmainプロセスから出さない
 * (不変条件「APIキーはmainプロセスのみ」)。存在有無だけをフラグで伝える
 */
export type SafeSettings = Omit<UserSettings, 'openaiApiKey'> & {
  hasOpenaiKey: boolean
}

/** リアルタイム議事録(右パネルに表示、数秒ごとに更新)。S21: 構造化(§6) */
export interface LiveMinutes {
  /** いま議論している論点(1行) */
  currentIssue: string
  /** 会議全体の概要(2行以内)。旧データ互換のためoptional */
  overview?: string
  /** 誰が何を言っているか(話者ごとの要点、新しい順ではなく論点順) */
  points: Array<{ speaker: string; text: string }>
  /** 決定事項(確定したもののみ) */
  decisions: string[]
  /** アクションアイテム(「担当: 内容(期限)」形式)。旧データ互換のためoptional */
  actionItems?: string[]
  /** 未解決・保留の論点 */
  openQuestions: string[]
}

/** 自動セットアップ(S6 v3)の結果サマリ。必要な仮想デバイスはBH16(AI音声注入口)のみ */
export interface SetupSummary {
  bh16: boolean
  error?: string
}

/** main→renderer のパイプライン状態通知 */
export interface AppStatus {
  listening: boolean
  sttEngine: string // 例: "local whisper.cpp (large-v3-turbo, Metal)"
  sttReady: boolean
  translatorReady: boolean // LLM(OpenAI/ローカル)が利用可能か
  /** S20-14: 現在の実効処理モード。保存値ではなくセッション境界で反映済みの値。 */
  processingMode: ProcessingMode
  /**
   * 使用中LLMの技術的な表示名(例: "OpenAI" / "ローカル Qwen3-4B (llama.cpp, Metal)")。
   * S29-1: UIの主表示には使わない(診断・E2E判定専用)。ユーザー向け表示はllmLocalから
   * `llmTier()`で導く
   */
  llmEngine?: string
  /**
   * S29-1: **実際に使われている**LLMがローカルか(設定値ではない)。
   * クラウド設定でもAPIキー無効時はローカルへ縮退するため、「セキュア」表示は
   * この実測値だけで出す。未検出はundefined
   */
  llmLocal?: boolean
  /** 通訳モード区間の実マイク名(S4-3のマイク解決に使用。既定入力がBH16へ一時切替中)。通常はnull */
  realMicLabel?: string | null
  /** システム既定入力のデバイス名(S7-7: アプリのマイクはこれと同一機へ自動追従) */
  systemMicLabel?: string | null
  /** V9: E2E専用のマイク上書きラベル(JIDO_E2E=1時のみmainが設定。製品動作では常にundefined) */
  e2eMicLabel?: string | null
  /**
   * S9-6拡張: JIDO_DEBUG=1時のみtrue。rendererがBH16入力を並行キャプチャして
   * 「相手が実際に聞く最終ミックス」をmainへ送りWAV保存する(製品動作では常にundefined)
   */
  debugAudioCapture?: boolean
  /**
   * 仮想マイク候補名(優先順)。mainのconfig(JIDO_VIRTUAL_MIC上書き込み)が単一ソースで、
   * rendererのsink解決・マイク除外はこれに従う(main/rendererで解決が割れると
   * TTSが別デバイスへ出て「相手に未送出」になる実バグの対策)
   */
  virtualMicCandidates?: readonly string[]
  message?: string // エラーやガイダンス
}

/** 議事録エクスポートの結果 */
export interface MinutesExportResult {
  ok: boolean
  path?: string
  error?: string
}

/** segment id ×言語に対する訳の逐次更新 */
export interface TranslationUpdate {
  segmentId: string
  lang: Lang
  text: string
  done: boolean
}
