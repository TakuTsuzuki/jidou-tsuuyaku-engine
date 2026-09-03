import { DEFAULT_UI_LAYOUT, type UiLayout } from './cockpitLayout'
import type { MinutesDetail } from './minutesDetail'
import type { SpeechTerminalOutcome } from './speechOutcome'

/** Core 12 wire language codes. Product IDs zh-Hans/pt-BR are mapped at the boundary. */
export type Lang = 'en' | 'ja' | 'zh' | 'ko' | 'es' | 'fr' | 'de' | 'pt' | 'hi' | 'id' | 'vi' | 'ar'
/** 聞き取り言語の指定('auto'は自動判定) */
export type ListenLang = Lang | 'auto'

/**
 * S20/S30: 翻訳・議事録・通訳音声の処理先。
 * local=全部Apple純正(SpeechAnalyzer/Translation/Foundation Models/AVSpeech)で
 * 追加ダウンロード不要(S30-5。旧S20-12のモデルDL機構は削除)
 */
export type ProcessingMode = 'cloud' | 'local'

export const LANG_LABEL: Record<ListenLang, string> = {
  en: 'English',
  ja: '日本語',
  zh: '中文',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português do Brasil',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
  ar: 'العربية',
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
  /** 言語別の訳。表示filterと独立して必要な相手laneの訳を保持する。 */
  translations?: Partial<Record<Lang, string>>
  /** 翻訳表示は実在するジョブ状態だけから導く。未指定=要求されていない。 */
  translationStates?: Partial<Record<Lang, TranslationState>>
  translationOutcomes?: Partial<Record<Lang, TranslationTerminalOutcome>>
  /** Exact terminal effect fact; absence means the segment is not a Speak delivery. */
  speechOutcome?: SpeechTerminalOutcome
  isFinal: boolean
  startMs: number
  endMs?: number
}

export type TranslationState = 'queued' | 'running' | 'done' | 'failed'
export type TranslationTerminalOutcome =
  | { kind: 'translated'; provider: string; textBytes: number }
  | { kind: 'failed'; retryable: boolean; reason: 'dependency-unavailable' | 'rate-limited' | 'unauthorized' | 'invalid-output' | 'adapter-failed' }

/**
 * P20: one canonical terminal result for a meeting.  A bounded timeout is
 * incomplete (the preserved artifacts are still usable); an explicit
 * dependency error is failed.  Both are distinct from complete in every
 * consumer, including stop/logout, history and generated minutes.
 */
export type MeetingFinalizationIssue = Readonly<{
  stage:
    | 'remote-flush'
    | 'my-flush'
    | 'remote-close'
    | 'my-close'
    | 'translation'
    | 'abort'
    | 'quiesce'
    | 'drain'
    | 'recording'
    | 'artifact'
    | 'release'
  kind: 'timeout' | 'error'
  reason: string
}>

export type MeetingFinalizationOutcome =
  | Readonly<{ kind: 'complete'; issues: readonly [] }>
  | Readonly<{ kind: 'incomplete'; issues: readonly MeetingFinalizationIssue[] }>
  | Readonly<{ kind: 'failed'; issues: readonly MeetingFinalizationIssue[] }>

/** 発言ログの表示形式と発話者filterは独立した軸として保持する。 */
export type TranscriptDisplayFormat = 'translated_with_original' | 'original'
export type TranscriptSpeakerFilter = 'both' | 'remote' | 'me'

export interface TranscriptDisplayPreferences {
  format: TranscriptDisplayFormat
  speakers: TranscriptSpeakerFilter
}

export const DEFAULT_TRANSCRIPT_DISPLAY: TranscriptDisplayPreferences = {
  format: 'translated_with_original',
  speakers: 'both'
}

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

/** GUI入力設定。provider keyだけはsafeStorage暗号化blob、その他はsettings.jsonに保存。 */
export interface UserSettings {
  openaiApiKey: string
  /** S20: cloud=OpenAI優先、local=端末内のllama.cpp/sayで完結 */
  processingMode: ProcessingMode
  /** 録音操作の登録キー(要 入力監視権限)。⌥Spaceトグルは常に併用可 */
  pttKey: PttKey
  /** 議事録の保存先フォルダ(空なら初回エクスポート時に選択→記憶) */
  minutesFolder: string
  /** R12: 会議ブリーフ(議題・参加者・用語集)。翻訳文脈・議事録タイトルに使う */
  meetingBrief: MeetingBrief
  /** S22: 画面共有・録画にコクピットを映さない(BrowserWindow.setContentProtection) */
  screenShareProtection: boolean
  /** S26-5: 3カラムのレイアウト状態(スプリッタ幅・折りたたみ)。再起動を跨いで復元 */
  uiLayout: UiLayout
  /** S3: 表示形式と発話者filterの独立した表示設定。 */
  transcriptDisplay: TranscriptDisplayPreferences
}

export const DEFAULT_SETTINGS: UserSettings = {
  openaiApiKey: '',
  processingMode: 'cloud',
  pttKey: 'fn',
  minutesFolder: '',
  meetingBrief: { agenda: '', participants: '', myRole: '', glossary: [] },
  screenShareProtection: true,
  uiLayout: DEFAULT_UI_LAYOUT,
  transcriptDisplay: DEFAULT_TRANSCRIPT_DISPLAY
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
  /** S49-2: このスナップショットを生成した記述粒度。旧データ互換のためoptional */
  detail?: MinutesDetail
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

/** 自動セットアップ(S6 v3)の結果サマリ。必要な仮想デバイスはAI音声注入口の仮想マイクのみ */
export interface SetupSummary {
  /** 仮想マイク(S30-14: NinjaMic 16ch)が存在するか */
  vmic: boolean
  error?: string
}

/**
 * S6-7(S33-4b): AI音声経路の自己診断の結果。ok=経路正常(届かないなら会議アプリの
 * マイク固定が原因)/ no-signal=準備完了後も受信信号なし / no-device=仮想マイク不在 /
 * unavailable=診断helperを開始できず、経路の正常・異常を判定していない
 */
export type LoopbackResult = 'ok' | 'no-signal' | 'no-device' | 'unavailable'

/** main→renderer のパイプライン状態通知 */
export interface AppStatus {
  listening: boolean
  /**
   * S47: 録音(音声WAVの永続保存)の明示オプトイン状態。既定はfalse=文字起こし・議事録のみ。
   * 相手の許可を得てユーザーがオンにしたセッションだけ音声が残る。停止で毎回falseへ戻る
   */
  recordingEnabled?: boolean
  /** Most recently sealed meeting; absent while no meeting has been stopped. */
  lastMeetingOutcome?: MeetingFinalizationOutcome
  sttEngine: string // 例: "local whisper.cpp (large-v3-turbo, Metal)"
  sttReady: boolean
  /** OD-4: persistent model lifecycle; renderer derives preparing/recovery UI from this field. */
  whisperModelState?: import('./whisperModelStatus').WhisperModelDownloadState
  translatorReady: boolean // LLM(OpenAI/ローカル)が利用可能か
  /** S20-14: 現在の実効処理モード。保存値ではなくセッション境界で反映済みの値。 */
  processingMode: ProcessingMode
  /**
   * S32-2: クラウド活性(インターネット到達+APIキーあり)。falseの間はUIに
   * 「クラウドなし」を表示し、STTはwhisperへ縮退・同時通訳は開始不可。
   * undefined=未通知(起動直後。クラウド前提で扱う)
   */
  cloudActive?: boolean
  /**
   * 使用中LLMの技術的な表示名(例: "OpenAI" / "ローカル Qwen3-4B (llama.cpp, Metal)")。
   * S29-1: UIの主表示には使わない(診断・E2E判定専用)。ユーザー向け表示はllmLocalから
   * `llmTier()`で導く
   */
  llmEngine?: string
  /**
   * S29-1: **実際に使われている**LLMがローカルか(設定値ではない)。
   * クラウド設定でもAPIキー無効時はローカルへ縮退するため、モード表示は
   * この実測値だけで出す。未検出はundefined
   */
  llmLocal?: boolean
  /** 通訳モード区間の実マイク名(S4-3のマイク解決に使用。既定入力が仮想マイクへ一時切替中)。通常はnull */
  realMicLabel?: string | null
  /** システム既定入力のデバイス名(表示用。S7-7の追従判定はmainのMicSessionControllerが行う) */
  systemMicLabel?: string | null
  /** S33-4a/S25: mainのネイティブ取込がいま実際に使っているマイク名(表示用)。null=取込停止 */
  activeMicLabel?: string | null
  /** S33-4a/S25: 検出済み仮想マイク(AI音声注入口)のCoreAudio名(表示用)。null=未検出 */
  virtualMicLabel?: string | null
  // 旧debugAudioCapture(renderer worklet出力タップ=dbg-tx-aiの有効化)と
  // 旧virtualMicCandidates(rendererのsink解決用候補伝搬)はS33-4bで撤去:
  // 再生・sink解決・デバッグ録音ともmain所有になり、rendererは音声を扱わない
  /**
   * S31-1: 通訳キー(`UserSettings.pttKey`)のグローバル監視が実際に生きているか。
   * 「入力監視」権限がない・ヘルパーのビルドに失敗した場合はfalseで、
   * rendererはキーバッジを実効フォールバック(⌥Space)へ倒す。
   * キー未設定(pttKey='none')でもfalse
   */
  pttReady?: boolean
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
  state?: TranslationState
  outcome?: TranslationTerminalOutcome
  /** relayが供給する論理セッション世代。旧providerとの互換のためoptional。 */
  sessionGeneration?: number
}
