import { boostCoreLanesReady } from '@shared/boostSttPolicy'
import { nextClockAnchorMs } from '@shared/transcriptClock'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { sendToWindow } from './ipcSend'
import type {
  AppStatus,
  AppSystemIssue,
  Lang,
  ListenOptions,
  LiveMinutes,
  MeetingBrief,
  MinutesExportResult,
  MeetingFinalizationIssue,
  MeetingFinalizationOutcome,
  OpenNote,
  TranscriptSegment,
  TranslationUpdate
} from '@shared/types'
import {
  IDLE_LOCAL_LANES,
  localProcessing,
  type BoostDegradedReason,
  type CoreLaneSnapshot,
  type MeetingProcessingState
} from '@shared/processingState'
import type { TranslationTerminalOutcome } from '@shared/types'
import {
  classifyTranslationFailure,
  decideTranslationRetry,
  parseTranslationRetryRequest,
  type TranslationFailure,
  type TranslationRetryResult
} from '@shared/translationRetry'
import { LANG_LABEL } from '@shared/types'
import {
  EXPORTED_MINUTES_DETAIL,
  LIVE_MINUTES_DEFAULT_DETAIL,
  isMinutesDetail,
  type MinutesDetail
} from '@shared/minutesDetail'
import { rmsInt16 } from '@shared/pcm'
import { shouldGenerateLiveMinutes } from '@shared/liveMinutesSchedule'
import { app, dialog } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { saveMinutesToFolder } from './minutesFile'
import {
  AudioLogWriter,
  initMeetingFolder,
  MeetingLogWriter,
  probeAudioJournalWrite
} from './sessionLog'
import { MeetingRecorder } from './pipeline/capture/recorder'
import { enforceAudioRetention, formatAudioRetentionOutcome } from './retention'
import { unlink } from 'node:fs/promises'
import type { AiAudioTarget } from './speak/aiAudio'
import { resolveSpeakTimes } from '@shared/speakTiming'
import { loadSettings, saveSettings } from './settings'
import { resolveUiLanguage, uiText } from '@shared/uiLanguage'
import { MinutesGenerator } from './pipeline/minutes/MinutesGenerator'
import { MinutesGenerationCache } from './pipeline/minutes/DetailedMinutesGenerator'
import { writeMinutes } from './minutesStore'
import type { StructuredMinutes } from '@shared/minutesStructured'
import { LiveMinutesGenerator } from './pipeline/minutes/LiveMinutesGenerator'
import { generateMeetingTitle } from './pipeline/minutes/TitleGenerator'
import {
  calendarEventOf,
  captureHistoryArtifactOwner,
  historyDisplayTitle,
  setAutoTitle,
  setCalendarEvent,
  setCandidateEventId,
  clearConfirmedAt,
  confirmedAtOf
} from './history'
import {
  createCalendarHelperRunner,
  ensureAppCalendar,
  listOverlappingEvents,
  pickStartingEvent,
  syncMeetingNoteToCalendar,
} from './calendarSync'
import { loadCounterpartLedger } from './counterpartStore'
import { resolveCounterpart, type Counterpart } from '@shared/counterparts'
import { composeMeetingContext, type MeetingContextCandidate } from '@shared/meetingContext'
import { config } from './config'
import { noteIsDeleted, runForNote } from './noteQueue'
import {
  correctSttLang,
  gateSttEvent,
  inferSupportedLang,
  missingTranslationTargets,
  normalizeLang,
  translationTargets
} from '@shared/langs'
import { shouldMerge } from '@shared/segmentMerge'
import { ProvisionalTranslator } from './pipeline/translate/provisional'
import { TranscriptAssembler } from '@shared/transcriptAssembler'
import { meetingStamp, pad2 } from '@shared/stamp'
import { renderTranscriptDocument, renderTranscriptMarkdown, renderMinutesWithTranscript } from '@shared/transcriptMarkdown'
import {
  forceResumeLimitMs,
  pauseStart,
  routeMicFrame,
  shouldForceResume,
  SILENT_INPUT_RMS,
  SilentInputDetector,
  type SpeakPhase
} from '@shared/micRouting'
import { LogArbiter, type AiOutInterval } from '@shared/logArbiter'
import {
  isCrossLaneTranscriptEcho,
  mapAudioClockInterval,
  type AudioClockAnchor,
  type AudioTimelineTranscript
} from '@shared/crossLaneEcho'
import { CrossLanePcmEvidence } from '@shared/crossLanePcm'
import { ChannelIngest, type IngestCounters } from './audio/ingest'
import { inspectAudioJournalDiskSpace } from './audio/audioJournalDiskSpace'
import { createListenStt, isLocalSttProviderName } from './pipeline/stt'
import type { SttEvent, SttProvider, SttSession } from './pipeline/stt/SttProvider'
import { getMtLane } from './helperProcesses'
import type { TranslationProvider, Translator } from './pipeline/translate/Translator'
import {
  getLlm,
  getProcessingMode,
  localLlmUnavailableReason,
  openAiUnavailableReason
} from './pipeline/llm'
import type { Llm } from './pipeline/llm'
import { ContextStore, transcriptSourceKey } from './pipeline/context/ContextStore'
import { MeetingStateExtractor } from './pipeline/context/MeetingStateExtractor'
import { distillProfile } from './pipeline/profile/distill'
import { profilePromptSection } from './pipeline/profile/inject'
import { loadProfile, saveProfile } from './pipeline/profile/store'
import type { SpeakTranscriptDraft } from './speak/transcriptAgent'
import type { EpochPair } from '@shared/languageProfile'
import type { SpeechTerminalOutcome } from '@shared/speechOutcome'
import type { LanguagePairChangedV2 } from '@shared/languageHistory'
import {
  whisperModelPresentation,
  type WhisperModelDownloadState
} from '@shared/whisperModelStatus'
import { toPublicStatusNotice } from './publicStatusNotice'
import {
  enqueueTranslationWork,
  takeNextTranslationWork,
  type TranslationTrack,
  type TranslationWork,
  type TranslationWorkOrigin
} from '@shared/translationWorkQueue'

interface TranslationLaneRuntime {
  running: TranslationWork | null
  pending: TranslationWork[]
}

/**
 * Listenパイプライン(docs/ARCHITECTURE.md §2):
 * 音声フレーム → STT(partial/final)→ EN字幕IPC
 *                     └ final → 文脈付きLLM翻訳(streaming)→ JA訳IPC
 *                              └ Live Minutes(デバウンス)→ 議事録IPC
 */
export class ListenPipeline {
  private session: SttSession | null = null
  private mySession: SttSession | null = null // 自分の実マイク常時書き起こし(S7-1)
  private stopPromise: Promise<AppStatus> | null = null
  /** The existing journal can own explicit speech without owning meeting inputs. */
  private standaloneSpeech = false
  /** Detached from input, but owned until close succeeds. Timeout never starts a second close. */
  private pendingProviderCloses = new Map<'remote-close' | 'my-close', {
    session: SttSession
    promise: Promise<void> | null
  }>()
  private remoteProvidesTranslations = false
  private myProvidesTranslations = false
  /** Apple volatile text is display-only; translating every revision wastes the latency win. */
  private remoteAllowsProvisionalTranslation = true
  private myAllowsProvisionalTranslation = true
  private store = new ContextStore()
  /** 永続設定の正。store.brief には会議中だけ S74-0 の候補文脈を重ねる。 */
  private userBrief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }
  /** S30-13/S13-1: reset後も世代ガード済みの議事録専用レーンを使う。 */
  private minutesLlm: Llm | null = null
  private providerRefreshGeneration = 0
  private translator: Translator | null = null
  /** S45-1: 自分ch字幕専用の翻訳レーン(localモード)。相手chと直列待ちを共有しない */
  private translatorMe: Translator | null = null

  private translatorFor(track: 'remote' | 'me'): Translator | null {
    return track === 'me' ? (this.translatorMe ?? this.translator) : this.translator
  }
  /**
   * S44-1: 速報(暫定)訳レーン。partialを文キャッシュ+latest-winsで訳して
   * state:'running'のTRANSLATIONとして流す。確定時は清書レーン(translate)が置換する
   */
  private readonly provisional = new ProvisionalTranslator(
    async (req) => {
      if (this.providerEffectsBlockedUntilProcessingCommit) return ''
      const translator = this.translatorFor(req.track)
      if (!translator) return ''
      let out = ''
      for await (const delta of translator.translateStream({
        text: req.text,
        targetLang: req.targetLang,
        sourceLang: req.sourceLang,
        mode: 'subtitle',
        // 速報レーンは低遅延優先: 重い文脈注入は清書レーン(translate)に任せる
        context: ''
      })) {
        out += delta
      }
      return out
    },
    (segmentId, target, text) =>
      this.sendTranslation({ segmentId, lang: target, text, done: false, state: 'running' }),
    () => config.listen.provisional
  )
  private liveMinutes: LiveMinutesGenerator | null = null
  private minutesCache = new MinutesGenerationCache()
  /** S49-2: Live・書き出し・停止時保存で共用する記述粒度。 */
  /** 表示粒度と保存は同じ会議の成功済みsource要約を再利用する。 */
  private minutesDetail: MinutesDetail = LIVE_MINUTES_DEFAULT_DETAIL
  /** T124: push済みLiveMinutesの現在値。renderer再読込時のpull同期に使う。 */
  private liveMinutesSnapshot: LiveMinutes | null = null
  private meetingStateExtractor: MeetingStateExtractor | null = null
  private liveTimer: ReturnType<typeof setTimeout> | null = null
  private liveBusy = false
  /** S49-2: 生成中の即時投影/全体再構築は1件に畳む。rebuildが常に優先する。 */
  private pendingLiveMinutesRefresh: 'none' | 'project' | 'rebuild' = 'none'
  /** S30-13: Listen開始時刻(議事録の生成猶予の起点)。未開始はnull */
  private listenStartedAtMs: number | null = null
  /** S30-13: 直近に議事録を生成した時刻(最短間隔の判定) */
  private lastLiveMinutesAtMs = 0
  private healthTimer: ReturnType<typeof setInterval> | null = null
  private remoteRetryTimer: ReturnType<typeof setTimeout> | null = null
  private remoteRetryAttempts = 0
  private remoteRetryExhausted = false
  /** S52-2: 現世代remoteセッションの実エンジンがクラウド系か(whisper以外) */
  private remoteSessionWasCloud = false
  private mySessionWasCloud = false
  /** S52-2: 現世代remoteセッションが転写イベントを1つでも受けたか */
  private remoteSessionSawSttEvent = false
  /** S52-2: 「確立成功後、転写イベント0のままエラー死」の連続数(イベント受信で0へ) */
  private cloudSttNoEventStreak = 0
  /** S52-2: 会議の残りをローカルwhisperへ強制(停止/リセット/refreshProvidersで解除) */
  private cloudSttForcedLocal = false
  /** S52-4: retryable翻訳失敗の自動drainタイマー(単一。多重スケジュール禁止) */
  private pendingTranslateRetryTimer: ReturnType<typeof setTimeout> | null = null
  /** S52-15: 録音・会議ログの書込失敗通知は会議ごとに1回 */
  private recordingBrokenNotified = false
  private sessionLogWriteErrorNotified = false
  private sttGapStartedAt: number | null = null
  private myRestarting = false
  /** S1-12: 復帰は無期限指数バックオフ(1s→30s上限)。打ち切りによる永久死を廃止 */
  private myBackoff = newBackoff()
  private retryStrugglingNotified = false
  private remoteGeneration = 0
  private myGeneration = 0
  private languageRevision = 0
  private languageTransition: Promise<void> = Promise.resolve()
  private remoteStabilizationEnabled = false
  private myStabilizationEnabled = false
  private readonly remoteAssembler: TranscriptAssembler
  private readonly myAssembler: TranscriptAssembler
  /** Audio intervals belong to the bounded pre-commit window, not display clocks. */
  private readonly assemblyAudio = {
    remote: new Map<string, AudioTimelineTranscript>(),
    me: new Map<string, AudioTimelineTranscript>()
  }
  /** R17: マージ判定はトラック(remote/me)ごとに独立(相互汚染の防止) */
  private lastFinalByTrack = new Map<'remote' | 'me', TranscriptSegment>()
  /** S58-2: final到着時刻ではなく、各STT sessionへ最初のPCMを送った音声時刻で照合する。 */
  private remoteSessionAudioClockMs = 0
  private mySessionAudioClockMs = 0
  /** 現STT世代がfinalで確定した音声時計。障害復帰はこれ以降のみを再送する。 */
  private remoteLastFinalAudioEndMs = 0
  private myLastFinalAudioEndMs = 0
  private remoteAudioClockAnchors: AudioClockAnchor[] = []
  private myAudioClockAnchors: AudioClockAnchor[] = []
  private remotePendingAudioStartMs: number | null = null
  private myPendingAudioStartMs: number | null = null
  private remoteAudioFinals: AudioTimelineTranscript[] = []
  private meAudioFinals: AudioTimelineTranscript[] = []
  private readonly crossLanePcm = new CrossLanePcmEvidence(config.journal.capacityMs, {
    sampleRate: config.listen.stt.sampleRate,
    threshold: config.listen.crossLaneEcho.pcmCorrelationThreshold,
    maxLagMs: config.listen.crossLaneEcho.maxCorrelationLagMs,
    lagStepMs: config.listen.crossLaneEcho.correlationLagStepMs,
    downsampleFactor: config.listen.crossLaneEcho.correlationDownsampleFactor,
    minEvidenceMs: config.listen.crossLaneEcho.minCorrelationEvidenceMs,
    maxEvidenceMs: config.listen.crossLaneEcho.maxCorrelationEvidenceMs
  })
  private translationLanes: Record<TranslationTrack, TranslationLaneRuntime> = {
    remote: { running: null, pending: [] },
    me: { running: null, pending: [] }
  }
  private translationSequence = 0
  private sessionSegments = new Map<string, TranscriptSegment>()
  private visibleDraftIds = new Set<string>()
  /**
   * S1-13(v3): 未確定の行の表示開始時刻は、初めて出たときの値で固定する。速報は更新のたびに
   * 開始時刻が動き(使い終わった部分を外す・遅れた更新はアンカーの取り直しで「いま」へ寄る)、
   * 未確定の2行が入れ替わって見えた。確定・取り消しで外す。
   */
  private draftDisplayStartMs = new Map<string, number>()
  private sessionStamp: string | null = null
  private initialCapabilitySelection: EpochPair | null = null
  /** S35: 会議フォルダのsegments.jsonlライター(null=永続化なしで続行) */
  private meetingLog: MeetingLogWriter | null = null
  /** S35-4: audio.jsonl(音声チャンクのメタイベント)ライター */
  private audioLog: AudioLogWriter | null = null
  /** S35: 現在の会議フォルダ(履歴・ai録音のtargetが参照) */
  private meetingDir: string | null = null
  private meetingId: string | null = null
  /** S72-1: 開いているノートの識別。停止中も保持し、`meetingId`(稼働runの印)とは別に持つ */
  private noteMeetingId: string | null = null
  private noteRuns = 0
  private currentCalendarCandidate: (MeetingContextCandidate & { eventId?: string }) | null = null
  private currentCounterpart: Counterpart | null = null
  /** S72-7/S60-9: 単独発話だけが開いたノートは、その発話の停止で閉じる(独立記録のまま。会議には持ち越さない) */
  private noteOpenedBySpeech = false
  /** S35-8: remote(タップ)/mic(自分の生声)の会議フォルダ録音。会議フォルダと同寿命 */
  private remoteRec: MeetingRecorder | null = null
  private micRec: MeetingRecorder | null = null
  /**
   * S47: 録音(音声WAVの永続保存)の明示オプトイン。既定オフ=文字起こし・議事録のみが基本形。
   * 相手の許可を得てオンにしたセッションだけ音声を残す。停止で毎回falseへ戻す
   */
  private recordingEnabled = false
  /** Monotonic within one meeting; every OFF→ON gets disjoint WAV names. */
  private recordingConsentEpoch = 0
  private threadGeneration = 0
  private status: AppStatus
  private readonly sessionsDir: () => string
  private readonly hasPushTranslations: boolean
  private translationUsesCloud = false
  private processingDegradedSink: ((reason: BoostDegradedReason) => void) | null = null
  /** Direct-cloud sessions may be transport-ready before Boost is committed. */
  private providerEffectsBlockedUntilProcessingCommit = false
  /** 直近に通知した core lane snapshot(変化検出用) */
  private lastCoreLanesSnapshot = ''

  private readonly arbiter: LogArbiter

  constructor(
    private win: () => BrowserWindow | null,
    aiOutIntervals: () => AiOutInterval[] = () => [],
    private readonly cloudSttProvider?: SttProvider,
    pushTranslations?: TranslationProvider,
    sessionsDir?: () => string,
    private readonly onForceResume?: () => void,
    private readonly minutesTranslator?: Translator
  ) {
    this.sessionsDir =
      sessionsDir ??
      (() =>
        typeof app?.getPath === 'function'
          ? join(app.getPath('userData'), 'sessions')
          : join(tmpdir(), `jido-listen-tests-${process.pid}`, 'sessions'))
    this.arbiter = new LogArbiter(config.listen.logArbiter, aiOutIntervals)
    this.hasPushTranslations = pushTranslations !== undefined
    const createAssembler = (track: 'remote' | 'me'): TranscriptAssembler => new TranscriptAssembler({
      ...config.listen.stt.stabilization,
      onDrafts: (upserts, removeIds) => {
        for (const id of removeIds) this.removeTranscriptSegment(id)
        for (const segment of upserts) this.sendTranscript(segment)
      },
      onCommit: (segments, sourceIds) => {
        const evidence = this.assemblyAudio[track]
        const intervals = sourceIds.map(ids => ids.map(id => evidence.get(id)))
        evidence.clear()
        for (const [index, segment] of segments.entries()) {
          const parts = intervals[index]
          const audio = parts.every((part): part is AudioTimelineTranscript => part !== undefined)
            ? { id: segment.id, text: segment.text, parts,
                startMs: Math.min(...parts.map(part => part.startMs)),
                endMs: Math.max(...parts.map(part => part.endMs)) }
            : null
          if (track === 'me' && audio && this.isAcousticEcho(audio)) {
            this.removeTranscriptSegment(segment.id)
            continue
          }
          this.commitAcceptedFinal(segment, track,
            track === 'remote' ? this.remoteProvidesTranslations : this.myProvidesTranslations,
            Date.now(), audio)
        }
      }
    })
    this.remoteAssembler = createAssembler('remote')
    this.myAssembler = createAssembler('me')
    this.status = {
      listening: false,
      recordingEnabled: false, // S47: 録音は既定オフ(明示オプトイン)
      sttEngine: '-',
      sttReady: false,
      translatorReady: false,
      processingState: localProcessing({ kind: 'checking' }),
      note: null // S72: 起動直後はノート無し
      // 旧captureVoiceProcessing(T80-①のrenderer EC上書き)はS33-4aで撤去:
      // JIDO_CAPTURE_ECはmainの取込セッション(config.micCapture.voiceProcessing)が直接読む
      // 旧virtualMicCandidates(rendererのsink解決用候補伝搬)はS33-4bで撤去:
      // sink解決はmainのSpeakPlaybackへ一元化され、rendererは音声を扱わない
    }
    pushTranslations?.subscribe('remote', (update) => this.onPushTranslation(update, 'remote'))
    pushTranslations?.subscribe('my', (update) => this.onPushTranslation(update, 'my'))
    void this.refreshProviders()
  }

  /**
   * LLM(OpenAI > Apple Foundation Models, S2-3/S30-1)を検出しプロバイダを初期化する。
   * GUI設定の保存時にも呼ばれる
   */
  async refreshProviders(): Promise<void> {
    const generation = ++this.providerRefreshGeneration
    // refresh中のresetが、前世代の議事録LLMで生成器を作り直さないよう未確定に戻す。
    this.minutesLlm = null
    // S52-2: プロバイダ再構成は縮退判断の前提が変わる(キー再設定等)。
    // クラウド強制縮退を解除し、次のSTTセッションはまたクラウドから試す
    this.cloudSttForcedLocal = false
    this.cloudSttNoEventStreak = 0
    // S20-15: 再検出中を即時可視化する(旧エンジン名を出し続けると
    // 「切替が反映されない」ように見える実地フィードバック対策)
    this.sendStatus({ llmEngine: undefined, llmLocal: undefined, message: '翻訳エンジンを切替中…' })
    // S69-2: pull字幕は端末内。非対応言語のrelay STTは付随するpush翻訳を使う。
    this.translator = getMtLane('listen')
    this.translatorMe = getMtLane('listen-me')
    this.translationUsesCloud = getProcessingMode() === 'cloud' && this.hasPushTranslations
    const minutesLlm = await getLlm('live-minutes', true)
    if (generation !== this.providerRefreshGeneration) return
    this.installMinutesLlm(minutesLlm, true)
    // 初期化完了前に到着し翻訳を保留したセグメントを再スケジュール
    // (起動直後の最初の発言が無言で未翻訳のまま残る実バグの対策)
    this.drainPendingTranslations()
    const openAiIssue = openAiUnavailableReason()
    const localIssue = localLlmUnavailableReason()
    const localMode = getProcessingMode() === 'local'
    this.sendStatus({
      translatorReady: !!this.translator,
      llmEngine: minutesLlm?.label,
      // S29-1: 表示は設定値でなく実プロバイダで決める(縮退時に誤った区分を出さない)
      llmLocal: minutesLlm?.local,
      message: minutesLlm
        ? openAiIssue
          ? `OpenAIが利用できないためApple Intelligenceで続行中: ${openAiIssue}`
          : undefined
        : localMode
          ? `ローカルLLMを利用できません: ${localIssue ?? 'Apple Intelligenceの状態を確認してください'}`
          : `LLM未検出: 議事録は無効です。⚙でOpenAIキーを設定してください${localIssue ? `(${localIssue})` : ''}`
    })
  }

  /** Recheck only the minutes lane; STT/translation sessions stay untouched. */
  async refreshMinutesProvider(): Promise<boolean> {
    const generation = ++this.providerRefreshGeneration
    const minutesLlm = await getLlm('live-minutes', true)
    if (generation !== this.providerRefreshGeneration) return false
    this.installMinutesLlm(minutesLlm, true)
    this.sendStatus({
      llmEngine: minutesLlm?.label,
      llmLocal: minutesLlm?.local
    })
    return minutesLlm?.local === false
  }

  private installMinutesLlm(minutesLlm: Llm | null, preserveMeetingLedger: boolean): void {
    this.minutesLlm = minutesLlm
    try {
      if (!minutesLlm) {
        this.liveMinutes = null
        this.meetingStateExtractor = null
        return
      }
      if (preserveMeetingLedger && this.liveMinutes && this.meetingStateExtractor) {
        this.liveMinutes.replaceLlm(minutesLlm)
        this.meetingStateExtractor.replaceLlm(minutesLlm)
        return
      }
      this.liveMinutes = new LiveMinutesGenerator(minutesLlm, this.store, { cache: this.minutesCache, minutesTranslator: this.minutesTranslator })
      this.meetingStateExtractor = new MeetingStateExtractor(minutesLlm, this.store)
    } finally {
      // 議事録 lane の事実(local/cloud/unavailable)が変わった
      this.notifyCoreLanesIfChanged()
    }
  }

  getStore(): ContextStore {
    return this.store
  }

  /** S61: 入場後の lane 障害は事実として Boost 調停(sink)へ渡す。listen は処理状態を導出しない。 */
  setBoostDegraded(reason: BoostDegradedReason): void {
    this.processingDegradedSink?.(reason)
  }

  /** Production composition routes lane facts to the main processing-state owner. */
  setProcessingDegradedSink(sink: (reason: BoostDegradedReason) => void): void {
    this.processingDegradedSink = sink
  }

  /** OD-4: model acquisition status is display-only and never changes recording state. */
  setWhisperModelState(state: WhisperModelDownloadState): void {
    const presentation = whisperModelPresentation(state)
    if (presentation.message !== null) {
      this.sendStatus({ message: presentation.message, whisperModelState: state })
      return
    }
    const modelMessages = [
      whisperModelPresentation({ kind: 'downloading', resumedBytes: 0 }).message,
      whisperModelPresentation({ kind: 'failed', reason: 'io_error' }).message
    ]
    this.sendStatus({
      ...(modelMessages.includes(this.status.message ?? null) ? { message: undefined } : {}),
      whisperModelState: state
    })
  }

  /**
   * R12: 会議ブリーフ(議題・参加者・用語集)を反映する(設定UI・起動時復元から)。
   * 用語集は翻訳プロンプト(S2)とRealtime文脈(S8-6)、議題は議事録タイトルに使われる
   */
  setBrief(brief: MeetingBrief): void {
    this.userBrief = { ...brief, glossary: brief.glossary.map((entry) => ({ ...entry })) }
    this.restoreUserBrief()
  }

  private restoreUserBrief(): void {
    this.store.brief = composeMeetingContext(this.userBrief, this.currentCalendarCandidate, this.currentCounterpart)
  }

  /** S74-0: 許可ダイアログを出さず、読取済み候補だけを現在 run の文脈へ重ねる。 */
  private async applyCalendarMeetingContext(stampAtStart: string | null): Promise<void> {
    this.restoreUserBrief()
    const runAtStart = this.noteRuns
    const startedWallMs = this.startedWallMs
    const settings = loadSettings({ deferOpenAiCredential: true })
    if (!settings.calendarSync) return
    // 読み取りは非同期。届いたときに同じノートが開いていなければ何もしない
    const stillSameNote = (): boolean => this.sessionStamp === stampAtStart && this.noteRuns === runAtStart && this.status.listening
    try {
      const run = createCalendarHelperRunner()
      const status = await run('status')
      if (status.authorization !== 'fullAccess') {
        console.warn(`[calendar] 開始時の会議文脈読取を省略: ${String(status.authorization ?? 'unknown')}`)
        return
      }
      // S74-0(v3): 再開時は自分が公開した暫定予定が開始時刻に重なる。自分の予定を候補にしない
      const ownEventId = stampAtStart ? calendarEventOf(stampAtStart)?.eventId : undefined
      const events = await listOverlappingEvents(run, {
        startMs: startedWallMs,
        endMs: startedWallMs + 1
      }, ownEventId ? [ownEventId] : [])
      const candidate = pickStartingEvent(events, startedWallMs)
      if (!candidate || !stillSameNote()) return
      const resolution = resolveCounterpart(
        candidate.attendees ?? [],
        loadCounterpartLedger(app.getPath('userData'))
      )
      this.currentCalendarCandidate = { title: candidate.title, attendees: candidate.attendees ?? [], ...(candidate.eventId ? { eventId: candidate.eventId } : {}) }
      this.currentCounterpart = resolution.counterpart
      this.restoreUserBrief()
      if (this.sessionStamp && stillSameNote()) {
        if (candidate.eventId) setCandidateEventId(this.sessionStamp, candidate.eventId)
      }
    } catch (error) {
      console.warn(`[calendar] 開始時の会議文脈読取に失敗: ${(error as Error).message}`)
    }
  }

  /** E2EデバッグAPIなどmainプロセス内から現在状態を参照する */
  getStatus(): AppStatus {
    return { ...this.status }
  }

  /** Actual core-lane evidence. Presentation and activation project this one snapshot. */
  processingLaneSnapshot(): CoreLaneSnapshot {
    if (!this.status.listening) return IDLE_LOCAL_LANES
    return {
      remoteStt: this.session
        ? this.remoteSessionWasCloud ? 'cloud' : 'local'
        : 'unavailable',
      myStt: this.mySession
        ? this.mySessionWasCloud ? 'cloud' : 'local'
        : 'unavailable',
      translation: this.translationUsesCloud &&
        (!this.hasPushTranslations || (this.remoteProvidesTranslations && this.remoteSessionWasCloud))
        ? 'cloud'
        : 'local',
      minutes: this.minutesLlm
        ? this.minutesLlm.local ? 'local' : 'cloud'
        : 'unavailable'
    }
  }

  /** S61/S69-2: active表示の最終gate。設定値でなく、言語別に期待されるSTT lane(端末内/cloud)と字幕・議事録laneの確立を確認する。 */
  cloudCoreReady(): boolean {
    return this.status.listening && this.status.sttReady &&
      boostCoreLanesReady(this.processingLaneSnapshot(), {
        meetingLanguage: this.langs.meetingLang, myLanguage: this.langs.myLang
      }) && this.processingLaneSnapshot().minutes === 'cloud'
  }

  /** S60: initial projection for a newly opened caption renderer. */
  getTranscriptSegments(): TranscriptSegment[] {
    return [...this.sessionSegments.values()]
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
      .map((segment) => ({
        ...segment,
        ...(segment.translations ? { translations: { ...segment.translations } } : {}),
        ...(segment.translationStates ? { translationStates: { ...segment.translationStates } } : {}),
        ...(segment.translationOutcomes ? { translationOutcomes: { ...segment.translationOutcomes } } : {})
      }))
  }

  /** T124: rendererへ公開済みのLiveMinutes現在値を防御的コピーで返す。 */
  getLiveMinutes(): LiveMinutes | null {
    const current = this.liveMinutesSnapshot
    if (!current) return null
    return {
      ...current,
      points: current.points.map((point) => ({ ...point })),
      decisions: current.decisions.map((decision) => ({ ...decision })),
      ...(current.actionItems
        ? { actionItems: current.actionItems.map((action) => ({ ...action })) }
        : {}),
      openQuestions: current.openQuestions.map((question) => ({ ...question }))
    }
  }

  getLangs(): ListenOptions {
    return this.langs
  }

  /** S12: 録音・文字起こし・議事録で共用する会議開始時stamp。 */
  setSessionStamp(stamp: string): void {
    this.sessionStamp = stamp
  }

  /** S11-8: Listen開始がmeeting.jsonをpublishする前にmain controllerがe1を固定する。 */
  setInitialCapabilitySelection(selection: EpochPair | null): void {
    if (selection && selection.activeEpoch !== 1) throw new Error('initial_epoch_must_be_one')
    this.initialCapabilitySelection = selection
  }

  /** S11-8 append-only runtime history。発話/audio journalとは独立のmeta追記。 */
  logLanguageChange(change: LanguagePairChangedV2): void {
    this.meetingLog?.logMeta(change as unknown as Record<string, unknown>)
  }

  logMeetingMeta(meta: Record<string, unknown>): void {
    this.meetingLog?.logMeta(meta)
  }

  currentMeetingId(): string | null {
    return this.meetingId
  }

  currentSessionStamp(): string | null {
    return this.sessionStamp
  }

  /**
   * S35: 会議フォルダを開き、segments.jsonlのライターを張る。
   * 失敗しても会議は止めない(永続化は補助機能。メモリ+md描画の従来経路は生きている)
   */
  private openMeetingLog(stamp: string, critical = false): void {
    void this.closeMeetingLog()
    try {
      const folder = initMeetingFolder(this.sessionsDir(), {
        stamp,
        t0WallMs: this.startedWallMs > 0 ? this.startedWallMs : Date.now(),
        myLang: this.langs.myLang,
        meetingLang: this.langs.meetingLang,
        ...(this.initialCapabilitySelection
          ? { initialSelection: this.initialCapabilitySelection }
          : {})
      })
      this.sessionStamp = folder.meta.stamp
      probeAudioJournalWrite(folder.dir)
      const diskSpace = inspectAudioJournalDiskSpace(folder.dir)
      if (diskSpace.kind === 'warning') {
        this.sendStatus({
          message: '⚠ 保存先の空き容量が500MB未満です。会議は継続しますが、不要な会議音声を削除してください。'
        })
      }
      // S52-15: 書込失敗(ディスク満杯等)の初回1回の可視化。永続化は補助機能のまま
      // (パイプラインは止めない)、無言で欠けるのだけを防ぐ
      this.meetingLog = new MeetingLogWriter(folder.segmentsPath, undefined, undefined, {
        onWriteError: (error) => this.noteSessionLogWriteError(error)
      })
      this.audioLog = new AudioLogWriter(folder.audioLogPath, undefined, undefined, {
        onWriteError: (error) => this.noteSessionLogWriteError(error)
      })
      this.meetingDir = folder.dir
      this.meetingId = folder.meta.meetingId
      this.noteMeetingId = folder.meta.meetingId
      this.noteRuns = 1
      this.noteOpenedBySpeech = false
      this.publishNote()
      this.recordingConsentEpoch = 0
      this.recordingBrokenNotified = false
      this.sessionLogWriteErrorNotified = false
      // S35-8: remote/micの2chはListenが録音器を所有する(会議フォルダと同寿命。
      // resetThreadでフォルダと一緒に張り替わり、E2Eの直接注入経路でも録音される)
      // S47: ユーザーが明示的に録音をオンにしたセッションだけ生成する(既定オフ)
      if (config.recording.available && this.recordingEnabled) {
        const consentEpoch = ++this.recordingConsentEpoch
        this.remoteRec = this.newChannelRecorder(folder.audioDir, 'remote', consentEpoch)
        this.micRec = this.newChannelRecorder(folder.audioDir, 'mic', consentEpoch)
      }
    } catch (err) {
      this.meetingLog = null
      this.audioLog = null
      this.meetingDir = null
      this.meetingId = null
      this.noteMeetingId = null
      this.publishNote()
      if (critical) throw err
      this.sendStatus({ message: `会議フォルダの作成に失敗: ${(err as Error).message}` })
    }
  }

  /** S35-8: 会議フォルダ録音のチャンネル録音器(掃除なし。開閉はaudio.jsonlへ) */
  private newChannelRecorder(
    audioDir: string,
    channel: 'remote' | 'mic',
    consentEpoch: number
  ): MeetingRecorder {
    const audioLog = this.audioLog // 開設時点のライターに束ねる(フォルダ切替で混線させない)
    const sampleRate = config.recording.sampleRate
    return new MeetingRecorder(
      audioDir,
      {
        maxTotalBytes: Infinity,
        chunkMs: config.recording.chunkMs,
        sampleRate,
        maxDriftMs: config.recording.maxDriftMs
      },
      `${channel}-consent${String(consentEpoch).padStart(2, '0')}`,
      {
        onChunkOpen: (path, atMs) =>
          audioLog?.logChunkOpen({
            path: `audio/${basename(path)}`,
            channel,
            startMs: atMs - this.startedWallMs, // 会議相対ms(S35-3。t0WallMs=startedWallMs)
            sampleRate
          }),
        onChunkClose: (path, durationMs) =>
          audioLog?.logChunkClose(`audio/${basename(path)}`, durationMs),
        // S52-15: 書込失敗でbroken遷移した瞬間の可視化(明示オプトインした録音が無言で消えない)
        onBroken: (error) => this.noteRecordingBroken(channel, error)
      }
    )
  }

  /** S52-15: 録音書込失敗の可視化。broken遷移は録音器ごとに1回、ユーザー通知は会議ごとに1回 */
  private noteRecordingBroken(channel: 'remote' | 'mic', error: unknown): void {
    this.logMeetingMeta({
      event: 'recording_broken',
      at: Date.now(),
      channel,
      reason: error instanceof Error ? error.message : 'recording-write-failed'
    })
    if (this.recordingBrokenNotified) return
    this.recordingBrokenNotified = true
    this.announceMessage(
      '⚠ 録音の書き込みに失敗したため、この会議の録音を停止しました(文字起こしは継続します)'
    )
  }

  /** S52-15: 会議ログ(segments/audio jsonl)の書込失敗を初回1回だけユーザーへ可視化する */
  private noteSessionLogWriteError(error: unknown): void {
    if (this.sessionLogWriteErrorNotified) return
    this.sessionLogWriteErrorNotified = true
    const reason = error instanceof Error ? `(${error.message})` : ''
    this.announceMessage(
      `⚠ 会議ログの書き込みに失敗しています。ディスク容量を確認してください${reason}`
    )
  }

  private closeMeetingLog(): Promise<void> {
    const log = this.meetingLog
    const audioLog = this.audioLog
    const recorders = [this.remoteRec, this.micRec].filter(
      (r): r is MeetingRecorder => r !== null
    )
    this.meetingLog = null
    this.audioLog = null
    this.meetingDir = null
    this.meetingId = null
    this.noteMeetingId = null
    this.noteRuns = 0
    this.remoteRec = null
    this.micRec = null
    this.publishNote()
    return (async () => {
      // 録音器→audio.jsonlの順に確定する(close行がライターclose前に積まれる)
      await Promise.all(recorders.map((r) => r.stop()))
      await audioLog?.close()
      await log?.close()
    })()
  }

  /**
   * S72-2: run停止。録音器を閉じ、ジャーナルを書き切るが、ノート(フォルダ・writer・
   * 時刻系)は開いたままにする。`meetingId`(稼働runの印)だけを下ろす
   */
  private suspendMeetingLog(): Promise<void> {
    const recorders = [this.remoteRec, this.micRec].filter(
      (r): r is MeetingRecorder => r !== null
    )
    this.remoteRec = null
    this.micRec = null
    this.meetingId = null
    const log = this.meetingLog
    const audioLog = this.audioLog
    return (async () => {
      await Promise.all(recorders.map((r) => r.stop()))
      await audioLog?.flush()
      await log?.flush()
    })()
  }

  /** S72-1: 開いているノートがあるか(停止中でも真。新しいノート/終了で偽) */
  hasOpenNote(): boolean {
    return this.meetingLog !== null && this.noteMeetingId !== null
  }

  /** S72-1/S72-8: 終了時にノートを閉じる(メモリは保持しない前提。will-quit専用) */
  closeNote(): Promise<void> {
    this.sessionStamp = null
    return this.closeMeetingLog()
  }

  private publishNote(): void {
    const stamp = this.sessionStamp
    const note: OpenNote | null = stamp && this.noteMeetingId && this.meetingLog
      ? { stamp, meetingId: this.noteMeetingId, startedAtMs: this.startedWallMs, runs: this.noteRuns }
      : null
    const current = this.status.note ?? null
    if (current === note || (current && note && current.stamp === note.stamp &&
      current.meetingId === note.meetingId && current.runs === note.runs)) return
    this.sendStatus({ note })
  }

  /** S35: 現在の会議フォルダ(null=未開設)。履歴UI・デバッグが参照する */
  currentSessionDir(): string | null {
    return this.meetingDir
  }

  /**
   * S47: 録音(音声の永続保存)のセッション単位オプトイン。
   * 会議中のオンはその時点から録音を開始する(相手の許可を得てから録る=許可前の音声は残さない)。
   * 会議中のオフは以後の書き込みを止める(オン区間に書いた分は残す)。
   * オン/オフの時刻はmeeting metaへ追記し、いつから録っていたかの証跡を残す
   */
  setRecordingEnabled(on: boolean, authorization?: {
    policyVersion: string
    attestedAt: string
    meetingId: string
  }): Promise<void> {
    if (this.recordingEnabled === on) return Promise.resolve()
    if (on) {
      if (!config.recording.available ||
        !this.meetingId ||
        authorization?.meetingId !== this.meetingId ||
        authorization.policyVersion !== 'recording-v1' ||
        !Number.isFinite(Date.parse(authorization.attestedAt))) {
        return Promise.reject(new Error('recording_authorization_required'))
      }
      this.recordingEnabled = true
      if (this.meetingDir && this.audioLog && !this.remoteRec) {
        const audioDir = join(this.meetingDir, 'audio')
        const consentEpoch = ++this.recordingConsentEpoch
        this.remoteRec = this.newChannelRecorder(audioDir, 'remote', consentEpoch)
        this.micRec = this.newChannelRecorder(audioDir, 'mic', consentEpoch)
      }
      this.logMeetingMeta({
        event: 'recording_enabled',
        at: Date.now(),
        policyVersion: authorization?.policyVersion ?? 'missing',
        attestedAt: authorization?.attestedAt ?? 'missing',
        authorizedMeetingId: authorization?.meetingId ?? 'missing'
        , consentEpoch: this.recordingConsentEpoch
      })
      this.sendStatus({ recordingEnabled: true })
      return Promise.resolve()
    } else {
      // Admission を同期的に閉じてから writer の close を待つ。
      this.recordingEnabled = false
      const recorders = [this.remoteRec, this.micRec].filter(
        (r): r is MeetingRecorder => r !== null
      )
      this.remoteRec = null
      this.micRec = null
      this.logMeetingMeta({ event: 'recording_disabled', at: Date.now() })
      this.sendStatus({ recordingEnabled: false })
      return Promise.all(recorders.map((r) => r.stop())).then(
        () => undefined,
        (error: unknown) => {
          this.noteRecordingCloseIncomplete(['remote', 'mic'], error)
          throw error
        }
      )
    }
  }

  /** Durable typed marker used when any detached recording writer cannot close. */
  noteRecordingCloseIncomplete(channels: readonly string[], error: unknown): void {
    this.logMeetingMeta({
      event: 'recording_close_incomplete',
      at: Date.now(),
      channels: [...channels],
      recoverable: true,
      reason: error instanceof Error ? error.message : 'recording-close-failed'
    })
  }

  /**
   * S35-8: aiチャンネル録音の書き込み先(SpeakのAiAudioRecorderが参照)。
   * 録音無効・会議フォルダ未開設ならnull=ai録音も止まる
   */
  aiAudioTarget(): AiAudioTarget | null {
    if (!this.meetingDir || !this.audioLog || !config.recording.available) return null
    if (!this.recordingEnabled) return null // S47: 明示オプトインなしではaiチャンネルも録らない
    return {
      audioDir: join(this.meetingDir, 'audio'),
      log: this.audioLog,
      consentEpoch: this.recordingConsentEpoch,
      relMs: (wallMs) => Math.max(0, Math.round(wallMs - this.startedWallMs))
    }
  }

  /**
   * S13-1/R20: STT・タップ・録音を継続したまま、現在スレッドだけを初期化する。
   * 世代を進めることで、初期化前に開始済みの非同期結果も新スレッドへ混入させない。
   */
  /**
   * S43-3: 会話状態のリセット(単一のリセット表)。
   * resetThread(スレッド初期化)とstart(新しい録音セッション)の両方がここを通る。
   * 旧実装はstart()がこの表の部分集合しか持たず、threadGenerationが停止→開始で
   * 進まないため、停止間際のin-flight翻訳が新セッションのstoreへ再挿入され、
   * ContextStore・議事録の内部状態も前の会議から漏れていた(AP-33/割り込みの一因)。
   * 状態フィールドを足したら、start専用でない限り必ずこの表へ入れる(CORE-0)。
   */
  /**
   * S72-4: run(開始→停止の1区間)ごとに戻す状態。再開でも新しいノートでも通す。
   * ノートに属するもの(確定セグメント・ContextStore・LiveMinutes・議事録cache・
   * threadGeneration)はここでは触らない
   */
  private resetRunState(): void {
    this.standaloneSpeech = false
    // AP-94: Boost投入中(hold中)に停止した会議の保留を次のrunへ持ち越さない。持ち越すと
    // 次の端末内会議で翻訳・議事録・drainが全て保留されたまま無音になる
    this.providerEffectsBlockedUntilProcessingCommit = false
    this.remoteAssembler.discard()
    this.myAssembler.discard()
    this.assemblyAudio.remote.clear()
    this.assemblyAudio.me.clear()

    if (this.liveTimer) clearTimeout(this.liveTimer)
    this.liveTimer = null
    this.liveBusy = false
    this.pendingLiveMinutesRefresh = 'none'

    for (const lane of Object.values(this.translationLanes)) {
      lane.running = null
      lane.pending = []
    }
    this.pendingTranslate.clear()
    // S52-4: pendingを捨てたらdrainタイマーも畳む(世代ガードに加えた即時停止)
    if (this.pendingTranslateRetryTimer) clearTimeout(this.pendingTranslateRetryTimer)
    this.pendingTranslateRetryTimer = null
    // S52-2: クラウド強制縮退は会議(run)単位。次のrunはまたクラウドから試す
    this.cloudSttForcedLocal = false
    this.cloudSttNoEventStreak = 0
    this.provisional.reset()
    this.visibleDraftIds.clear()
    this.draftDisplayStartMs.clear()
    this.lastFinalByTrack.clear()
    this.remoteAudioFinals = []
    this.meAudioFinals = []
    this.crossLanePcm.reset()
    this.resetRemoteSessionAudioClock()
    this.resetMySessionAudioClock()
    this.remotePendingAudioStartMs = null
    this.myPendingAudioStartMs = null
    this.arbiter.reset()
    this.speakSegmentStarts.clear()
    this.speakSegmentEnds.clear()
    this.acceptedSpeakFinalIds.clear()
  }

  /**
   * S43-3(v2)/S72-4: ノート境界(新しいノート)の単一リセット表。run状態に加えて
   * ノートに属する会話状態を破棄する。旧v1は停止→開始でもここを通していた
   */
  private resetConversationState(): void {
    this.resetRunState()
    this.threadGeneration++
    this.translationSequence = 0
    this.sessionSegments.clear()
    this.store.reset()
    this.currentCalendarCandidate = null
    this.currentCounterpart = null
    this.restoreUserBrief()
    this.liveMinutesSnapshot = null

    // Old background saves retain the old object; the next meeting gets a fresh cache.
    this.minutesCache = new MinutesGenerationCache()
    // previousを持つ生成器を作り直し、LiveMinutesの内部状態も破棄する。
    this.liveMinutes = this.minutesLlm
      ? new LiveMinutesGenerator(this.minutesLlm, this.store, { cache: this.minutesCache, minutesTranslator: this.minutesTranslator })
      : null
    this.meetingStateExtractor = this.minutesLlm
      ? new MeetingStateExtractor(this.minutesLlm, this.store)
      : null
  }

  /** S13-1/S72: 「新しいノート」。開いているノートを派生物込みで閉じ、Listen中なら新ノートを開く */
  async resetThread(stamp: string, canCommit: () => boolean = () => true): Promise<void> {
    if (this.stopPromise || this.pendingProviderCloses.size > 0) throw new Error('meeting-cleanup-pending')
    // S72-3: Listen中に押されたときも、旧ノートの派生物(transcript/minutes)を停止時と同じ経路で残す。
    // 停止中は直前の停止で保存済み(セグメント集合は変わっていない)なので再生成しない
    const previousStamp = this.sessionStamp
    const previousSegments = [...this.sessionSegments.values()]
    const previousDir = this.meetingDir
    if (this.status.listening && previousStamp && previousSegments.length > 0) {
      try {
        this.saveAutomaticArtifacts(previousStamp, previousSegments, previousDir, { kind: 'complete', issues: [] })
      } catch (err) {
        // 永続化は補助機能(S35)。旧ノートの派生物が作れなくても新しいノートは開く
        this.sendStatus({ message: `文字起こしの自動保存に失敗: ${(err as Error).message}` })
      }
    }
    // 新 meeting は必ず録音OFF。setRecordingEnabled(false)はawaitより前に
    // writer admissionをdetachする。会話世代も同じ同期区間で進め、旧非同期結果を封じる。
    const recordingClose = this.setRecordingEnabled(false)
    this.resetConversationState()
    await recordingClose
    if (!canCommit()) return
    await this.closeMeetingLog()
    if (!canCommit()) return
    // S30-13: 新スレッドは議事録の猶予・間隔もやり直す
    this.listenStartedAtMs = this.status.listening ? Date.now() : null
    this.lastLiveMinutesAtMs = 0
    if (!canCommit()) return
    if (this.status.listening) {
      // S35: スレッド初期化=新しい会議。前の会議のログを閉じ、新フォルダを開く。
      // startedWallMs(表示時刻の起点=S19-3)は触らない: セグメントのstartMsは
      // Listen開始起点で連続しており、t0WallMsも同じ起点でなければオフセット参照が壊れる
      this.setSessionStamp(stamp)
      this.openMeetingLog(stamp)
    } else {
      // S72-1: 停止中はノート無しへ戻す。stampは次の開始時に採番する(フォルダ名=開始時刻)
      this.sessionStamp = null
      this.startedWallMs = 0
      this.publishNote()
    }

    this.publishEmptyLiveMinutes()
    this.announceMessage('新しいノートを開きました')
  }

  private publishEmptyLiveMinutes(): void {
    const emptyLiveMinutes: LiveMinutes = {
      detail: this.minutesDetail,
      currentIssue: '',
      points: [],
      decisions: [],
      openQuestions: []
    }
    this.liveMinutesSnapshot = emptyLiveMinutes
    sendToWindow(this.win(), IPC.M2R.LIVE_MINUTES, emptyLiveMinutes)
  }

  hasStandaloneSpeech(): boolean {
    return this.standaloneSpeech && this.meetingLog !== null
  }

  /** Lazy speech-session admission: a fresh existing journal, no capture or provider start. */
  prepareStandaloneSpeech(): void {
    if (this.stopPromise || this.pendingProviderCloses.size > 0) throw new Error('meeting-cleanup-pending')
    if (this.status.listening || this.hasStandaloneSpeech()) return
    if (this.hasOpenNote()) {
      // S72-7: 開いているノートへ追記する(run状態だけ戻し、発言ログ・議事録は保つ)
      this.resetRunState()
      this.recordingEnabled = false
      this.listenStartedAtMs = null
      this.lastLiveMinutesAtMs = 0
      this.meetingId = this.noteMeetingId
      this.standaloneSpeech = true
      this.logMeetingMeta({ event: 'standalone_speech_started', at: Date.now() })
      this.sendStatus({ recordingEnabled: false })
      return
    }
    if (this.meetingLog) throw new Error('meeting-journal-still-active')
    const previousIds = [...this.sessionSegments.keys()]
    this.resetConversationState()
    this.recordingEnabled = false
    this.listenStartedAtMs = null
    this.lastLiveMinutesAtMs = 0
    this.startedWallMs = Date.now()
    this.sessionStamp = meetingStamp(new Date(this.startedWallMs))
    this.openMeetingLog(this.sessionStamp, true)
    this.noteOpenedBySpeech = true
    this.standaloneSpeech = true
    this.logMeetingMeta({ event: 'standalone_speech_started', at: this.startedWallMs })
    for (const id of previousIds) sendToWindow(this.win(), IPC.M2R.TRANSCRIPT_REMOVE, { id })
    this.publishEmptyLiveMinutes()
    this.sendStatus({ recordingEnabled: false })
  }

  private langs: ListenOptions = { meetingLang: 'ja', myLang: 'ja' }

  /** R13: 過去会議から蒸留したプロファイル(Listen開始時にロード)。S2-11でターゲット別に注入 */
  private loadedProfile: ReturnType<typeof loadProfile> | null = null
  private profileSectionByLang = new Map<Lang, string>()

  private profileSectionFor(target: Lang): string {
    const cached = this.profileSectionByLang.get(target)
    if (cached !== undefined) return cached
    const section = this.loadedProfile
      ? profilePromptSection(this.loadedProfile, config.profile.promptMaxTokens, target)
      : ''
    this.profileSectionByLang.set(target, section)
    return section
  }

  async start(
    opts?: ListenOptions,
    runtime?: { forceLocal?: boolean }
  ): Promise<AppStatus> {
    if (this.stopPromise || this.pendingProviderCloses.size > 0) throw new Error('meeting-cleanup-pending')
    if (this.status.listening) return this.status
    if (this.hasStandaloneSpeech()) await this.stop()
    if (opts) this.langs = opts
    // Q15: availability=true は session default ON を意味しない。
    this.recordingEnabled = false
    this.sendStatus({ recordingEnabled: false })
    // S72-1: 開いているノートがあれば再開(発言ログ・文脈・議事録を保つ)。無ければ新しいノート。
    const resuming = this.hasOpenNote()
    if (resuming) this.resetRunState()
    else this.resetConversationState()
    // S30-13: 議事録の生成猶予(startDelayMs)の起点
    this.listenStartedAtMs = Date.now()
    this.lastLiveMinutesAtMs = 0
    this.myBackoff = newBackoff()
    this.clearRemoteRetry()
    this.remoteRetryAttempts = 0
    this.remoteRetryExhausted = false
    this.sttGapStartedAt = null
    this.retryStrugglingNotified = false
    this.silentInput.reset()
    this.remoteSilent.reset()
    this.remoteSilentStreak = 0
    this.remoteRepairCount = 0
    this.remoteClockAnchorMs = null
    this.myClockAnchorMs = null
    this.resetRemoteSessionAudioClock()
    this.resetMySessionAudioClock()
    this.remotePendingAudioStartMs = null
    this.myPendingAudioStartMs = null
    this.journalDropNotified = false
    // 新セッションのジャーナルを張り直す(前セッションの音声を新会議へ持ち込まない)
    this.remoteIngest = this.newIngest()
    this.meIngest = this.newIngest()
    this.remoteFinalsEmitted = 0
    this.meFinalsEmitted = 0
    // 前セッションの取込停止タイムスタンプを引きずって誤った強制復帰をしない。
    // speakPhaseそのものはSpeakControllerの現在状態を映すため触らない
    this.forceResumedFromPhase = null
    this.myPausedSinceMs = pauseStart(
      null,
      !routeMicFrame(this.speakPhase, true).toMe,
      this.speakPhase,
      this.speakPhase,
      Date.now()
    )
    if (resuming) {
      // S72-2: 時刻系(startedWallMs=t0WallMs)とジャーナルはそのまま。境界だけを残す
      this.meetingId = this.noteMeetingId
      this.noteRuns += 1
      this.logMeetingMeta({
        event: 'run_resumed',
        at: Date.now(),
        runIndex: this.noteRuns,
        myLang: this.langs.myLang,
        meetingLang: this.langs.meetingLang,
        ...(this.initialCapabilitySelection ? { initialSelection: this.initialCapabilitySelection } : {})
      })
      // recordingConsentEpochは触らない: 再ONでノート内の単調増加を続ける(S35-8b)
      this.recordingBrokenNotified = false
      this.publishNote()
    } else {
      // S19-3: 表示時刻はListen開始からの壁時計経過へ統一。
      // remote音声クロックは最初のSTTイベントで壁時計へアンカーする。
      this.startedWallMs = Date.now()
      // S35: stampが未設定の入口(デバッグAPI等)でも会議フォルダが漏れないよう、
      // 既定生成はListen自身が持つ(呼び出し側の義務にすると入口ごとに漏れる)
      if (!this.sessionStamp) this.sessionStamp = meetingStamp(new Date())
      try {
        this.openMeetingLog(this.sessionStamp, true)
      } catch (err) {
        this.sendStatus({
          listening: false,
          sttReady: false,
          message: `録音ジャーナルを作成できません: ${(err as Error).message}`
        })
        return this.status
      }
    }
    try {
      this.loadedProfile = loadProfile(app.getPath('userData'))
    } catch {
      this.loadedProfile = null
    }
    this.profileSectionByLang.clear()
    // S74-0: helper の応答を待たずに開始する(CORE-1: 派生物の読み取りが会議開始を止めない)。
    // 応答が届いたときに別の会議へ移っていれば捨てる
    void this.applyCalendarMeetingContext(this.sessionStamp)
    this.sendStatus({
      listening: true,
      sttReady: false,
      message: '音声認識の準備中です。録音はOFFです。必要な会議だけ明示的に開始してください。'
    })
    this.startHealthChecks()
    void this.startInitialRemoteSession(runtime?.forceLocal)
    void this.startInitialMySession(runtime?.forceLocal)
    return this.status
  }

  async stop(): Promise<AppStatus> {
    if (this.stopPromise) return this.stopPromise
    // Own Stop before its capture hook can re-enter Stop or try starting a new meeting.
    const stopping = Promise.resolve().then(() => this.status.listening || this.hasStandaloneSpeech()
      ? this.stopCurrentMeeting() : this.retryProviderCloses())
    this.stopPromise = stopping
    try {
      return await stopping
    } finally {
      this.stopPromise = null
    }
  }

  private async stopCurrentMeeting(): Promise<AppStatus> {
    this.stopHealthChecks()
    this.clearRemoteRetry()
    // AP-94: 停止で hold は意味を失う(restartSttForProviderChange は非listeningで early return するため
    // ここで下ろさないと残る)
    this.providerEffectsBlockedUntilProcessingCommit = false
    // S47: 録音オプトインはセッション単位。停止で毎回オフへ戻し、次の会議へ引き継がない
    this.recordingEnabled = false
    this.sendStatus({ listening: false, recordingEnabled: false })
    const session = this.session
    const mySession = this.mySession
    const terminalIssues: MeetingFinalizationIssue[] = []
    // Input is already stopped. A failed assembler must not skip provider or log cleanup.
    terminalIssues.push(...await this.flushAssemblers(terminalIssues))
    terminalIssues.push(...(await Promise.all([
      this.awaitProviderTerminal('remote-flush', () => session?.flush?.(), 2_000, terminalIssues),
      this.awaitProviderTerminal('my-flush', () => mySession?.flush?.(), 2_000, terminalIssues)
    ])).filter((issue): issue is MeetingFinalizationIssue => issue !== null))
    this.session = null
    this.mySession = null
    if (session) this.pendingProviderCloses.set('remote-close', { session, promise: null })
    if (mySession) this.pendingProviderCloses.set('my-close', { session: mySession, promise: null })
    this.resetRemoteSessionAudioClock()
    this.resetMySessionAudioClock()
    this.remotePendingAudioStartMs = null
    this.myPendingAudioStartMs = null
    this.remoteProvidesTranslations = false
    this.remoteAllowsProvisionalTranslation = true
    this.remoteStabilizationEnabled = false
    this.myStabilizationEnabled = false
    this.myProvidesTranslations = false
    this.myAllowsProvisionalTranslation = true
    // P20/A-06: close may synchronously/asynchronously emit the terminal STT
    // final. Keep the captured generations current until both providers have
    // completed their bounded close, then flush the stabilization tail.
    terminalIssues.push(...await this.closePendingProviders())
    terminalIssues.push(...await this.flushAssemblers(terminalIssues))
    const translationTimeout = await this.drainTerminalTranslationJobs(5_000, terminalIssues)
    if (translationTimeout) terminalIssues.push(translationTimeout)
    const failedTranslations = [...this.sessionSegments.values()].flatMap((segment) =>
      Object.entries(segment.translationOutcomes ?? {})
        .filter(([, outcome]) => outcome?.kind === 'failed')
        .map(([lang]) => `${segment.id}:${lang}`)
    )
    if (failedTranslations.length > 0) {
      terminalIssues.push({
        stage: 'translation',
        kind: 'error',
        reason: `terminal-translation-failed:${failedTranslations.sort().join(',')}`
      })
    }
    this.logTerminalMeta({ meetingFinalization: this.finalizationOutcome(terminalIssues) }, terminalIssues)
    this.remoteGeneration++
    this.myGeneration++
    // Invalidate callbacks and withdraw drafts in one synchronous boundary: a
    // timed-out provider can still emit while translation drain is being awaited.
    for (const id of this.visibleDraftIds) this.removeTranscriptSegment(id)
    this.provisional.reset()
    // S72-1: 会議の停止はノートを閉じない。stamp・フォルダ・writerは次の再開または「新しいノート」まで保つ。
    // S72-7/S60-9: 単独発話だけが開いた独立記録は、その発話の停止で従来どおり閉じる
    const stamp = this.sessionStamp
    const closeNoteAfterRun = this.standaloneSpeech && this.noteOpenedBySpeech
    this.initialCapabilitySelection = null
    try {
      this.closeSttGap('stopped')
      this.logMeetingMeta({ event: 'run_stopped', at: Date.now(), runIndex: this.noteRuns })
    } catch (error) {
      terminalIssues.push({ stage: 'artifact', kind: 'error', reason: `meeting-log-meta:${String(error)}` })
    }
    const sessionDir = this.meetingDir // closeMeetingLogでnullになる前に控える(派生描画の書き先)
    // S35/S72-2: イベントログを書き切ってから停止を完了する(電源断以外で行を失わない)
    try {
      if (closeNoteAfterRun) {
        this.sessionStamp = null
        await this.closeMeetingLog()
      } else {
        await this.suspendMeetingLog()
      }
    } catch (error) {
      terminalIssues.push({ stage: 'artifact', kind: 'error', reason: `meeting-log-close:${String(error)}` })
    }
    const finalization = this.finalizationOutcome(terminalIssues)
    this.sendStatus({
      lastMeetingOutcome: finalization,
      ...(finalization.kind === 'complete'
        ? {}
        : { message: '会議の終了処理に未完了があります。保存済みの範囲を履歴で確認できます。' })
    })
    const segments = [...this.sessionSegments.values()]
    if (stamp && segments.length > 0) this.saveAutomaticArtifacts(stamp, segments, sessionDir, finalization)
    this.restoreUserBrief()
    // 単独発話runの停止は文字起こしだけを残す(議事録なし=S60-9)。フラグは派生物の判定後に下ろす
    this.standaloneSpeech = false
    // S35-9③: 音声合計の上限執行(会議終了後の非同期。自動削除はunlink=ゴミ箱を黙って
    // 膨らませない。保護付き会議は選定側で除外される)。失敗しても停止は完了させる
    try {
      void enforceAudioRetention(
        join(app.getPath('userData'), 'sessions'),
        config.retention.maxAudioTotalBytes,
        (p) => unlink(p)
      )
        .then((outcome) => {
          const message = formatAudioRetentionOutcome(outcome)
          if (message) this.announceMessage(message)
        })
        .catch(() => {})
    } catch {
      // userData未解決(テスト環境等)。保持ポリシーは次の停止時に再試行される
    }
    return this.status
  }

  private async closePendingProviders(): Promise<MeetingFinalizationIssue[]> {
    const artifactIssues: MeetingFinalizationIssue[] = []
    const issues = await Promise.all([...this.pendingProviderCloses].map(async ([stage, pending]) => {
      if (!pending.promise) {
        pending.promise = Promise.resolve().then(() => pending.session.close()).catch((error) => {
          pending.promise = null // Only a settled failure may start another close attempt.
          throw error
        })
      }
      const promise = pending.promise
      const issue = await this.awaitProviderTerminal(stage, () => promise, 2_000, artifactIssues)
      if (!issue) this.pendingProviderCloses.delete(stage)
      return issue
    }))
    return [...artifactIssues, ...issues.filter((issue): issue is MeetingFinalizationIssue => issue !== null)]
  }

  private async retryProviderCloses(): Promise<AppStatus> {
    if (this.pendingProviderCloses.size === 0) return this.status
    const closeIssues = await this.closePendingProviders()
    // Earlier flush/translation/artifact failures describe preserved data; closing a
    // provider later cannot repair them, nor should retry rerun artifact generation.
    const issues = [
      ...(this.status.lastMeetingOutcome?.issues ?? []).filter((issue) =>
        issue.stage !== 'remote-close' && issue.stage !== 'my-close'),
      ...closeIssues
    ]
    this.sendStatus({ lastMeetingOutcome: this.finalizationOutcome(issues) })
    return this.status
  }

  private finalizationOutcome(issues: MeetingFinalizationIssue[]): MeetingFinalizationOutcome {
    return issues.length === 0
      ? { kind: 'complete', issues: [] }
      : { kind: issues.some((issue) => issue.kind === 'error') ? 'failed' : 'incomplete', issues: [...issues] }
  }

  private logTerminalMeta(meta: Record<string, unknown>, issues: MeetingFinalizationIssue[]): void {
    try {
      this.meetingLog?.logMeta(meta)
    } catch (error) {
      issues.push({ stage: 'artifact', kind: 'error', reason: `meeting-log-meta:${String(error)}` })
    }
  }

  private async awaitProviderTerminal(
    stage: 'remote-flush' | 'my-flush' | 'remote-close' | 'my-close',
    operation: () => void | Promise<void> | undefined,
    maximumMs: number,
    artifactIssues: MeetingFinalizationIssue[] = []
  ): Promise<MeetingFinalizationIssue | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.resolve().then(operation),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('provider-terminal-timeout')), maximumMs)
        })
      ])
      return null
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'provider-terminal-failed'
      this.logTerminalMeta({
        terminalSttAck: 'incomplete',
        stage,
        waitedMs: maximumMs,
        reason
      }, artifactIssues)
      return {
        stage,
        kind: reason === 'provider-terminal-timeout' ? 'timeout' : 'error',
        reason
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** Stop must not report success while an admitted final translation is queued. */
  private async drainTerminalTranslationJobs(
    deadlineMs: number,
    artifactIssues: MeetingFinalizationIssue[]
  ): Promise<MeetingFinalizationIssue | null> {
    const deadline = Date.now() + deadlineMs
    while (this.activeTranslationWorks().length > 0 && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
    const remaining = this.activeTranslationWorks()
    if (remaining.length > 0) {
      const pendingIds = [...new Set(remaining.map((work) => work.segment.id))].sort().join(',')
      this.logTerminalMeta({ terminalDrain: 'incomplete', pendingTranslationIds: pendingIds }, artifactIssues)
      this.sendStatus({ message: '終了時の一部翻訳を確定できず、未完了として保存しました。' })
      return { stage: 'translation', kind: 'timeout', reason: `pending:${pendingIds}` }
    }
    return null
  }

  /** S11: Listen中の言語変更を即時反映し、会議言語変更時だけ相手STTを再起動する。 */
  async setLangsLive(opts: ListenOptions, runtime?: { forceLocal?: boolean }): Promise<void> {
    const meetingLangChanged = opts.meetingLang !== this.langs.meetingLang
    const myLangChanged = opts.myLang !== this.langs.myLang
    this.langs = opts
    if (!meetingLangChanged && !myLangChanged) return

    // Invalidate old results synchronously, then rebuild pending backfill for the new revision.
    const revision = ++this.languageRevision
    for (const lane of Object.values(this.translationLanes)) lane.pending = []
    this.pendingTranslate.clear()
    this.backfillTranslations()
    if (myLangChanged) this.scheduleLiveMinutes({ immediate: true })
    if (!this.status.listening) return

    // Last-write-wins: invalidate callbacks synchronously, then serialize the
    // close/start transition. Rapid ja→auto→zh changes cannot revive an old WS.
    // S62-5: 各レーンは相手側の言語も並走認識するので、どちらの言語が変わっても両レーンを張り直す。
    const restartRemote = meetingLangChanged || myLangChanged
    const restartMy = meetingLangChanged || myLangChanged
    if (restartRemote) {
      this.remoteAssembler.flush()
      this.lastFinalByTrack.delete('remote')
    }
    if (restartMy) { this.myAssembler.flush(); this.lastFinalByTrack.delete('me') }
    const previousRemote = restartRemote ? this.session : null
    const previousMy = restartMy ? this.mySession : null
    if (restartRemote) {
      this.session = null
      this.resetRemoteSessionAudioClock()
      this.remotePendingAudioStartMs = null
      this.remoteProvidesTranslations = false
      this.remoteAllowsProvisionalTranslation = true
      this.remoteGeneration++
    }
    if (restartMy) {
      this.mySession = null
      this.resetMySessionAudioClock()
      this.myPendingAudioStartMs = null
      this.myProvidesTranslations = false
      this.myAllowsProvisionalTranslation = true
      this.myGeneration++
    }
    this.languageTransition = this.languageTransition
      .catch(() => {})
      .then(async () => {
        await Promise.all([
          this.awaitProviderTerminal('remote-flush', () => previousRemote?.flush?.(), 2_000)
            .then(() => this.awaitProviderTerminal('remote-close', () => previousRemote?.close(), 2_000)),
          this.awaitProviderTerminal('my-flush', () => previousMy?.flush?.(), 2_000)
            .then(() => this.awaitProviderTerminal('my-close', () => previousMy?.close(), 2_000))
        ])
        if (!this.status.listening || revision !== this.languageRevision) return
        await Promise.all([
          restartRemote
            ? this.restartRemoteSession(
                meetingLangChanged ? '会議言語を切り替えました' : '自分の言語を切り替えました',
                runtime?.forceLocal
              )
            : undefined,
          restartMy ? this.restartMySession(null, runtime?.forceLocal) : undefined
        ])
      })
    return this.languageTransition
  }

  /** S11-2: 現在の言語設定で不足する訳を、直近100件の確定セグメントへ追加生成する。 */
  private backfillTranslations(): void {
    const recentFinals = [...this.sessionSegments.values()]
      .filter((seg) => seg.isFinal)
      .sort((left, right) => right.startMs - left.startMs)
      .slice(0, 100)
    for (const seg of recentFinals) {
      const targets = this.translationTargetsFor(seg)
      if (missingTranslationTargets(targets, seg.translations).length > 0) {
        this.scheduleTranslation(seg, 'backfill')
      }
    }
  }

  /** Speakフェーズ連動の取込制御(S7-4は micRouting.ts の純関数で判定。相手chは常時取込=S4-2v3) */
  private speakPhase: SpeakPhase = 'idle'
  private myPausedSinceMs: number | null = null
  /** 強制復帰の発生元フェーズ。固着フェーズの再通知だけを無視し、新しい遷移は受理する */
  private forceResumedFromPhase: SpeakPhase | null = null

  setSpeakPhase(phase: SpeakPhase): void {
    if (this.forceResumedFromPhase !== null) {
      // 固着したフェーズはpartial更新等で同名フェーズを再通知し続けるため無視する。
      // 異なるフェーズへの遷移=状態機械が生きている証拠なので、通常の追跡へ戻す
      // (旧実装の「idleまで全部無視」は、復帰後の本物のspeakingを取りこぼす穴があった)
      if (phase === this.forceResumedFromPhase) return
      this.forceResumedFromPhase = null
    }
    // S17-7: live中はme取込が止まり音声クロックが凍結するため、live離脱後の最初の
    // me確定が「直前発話の2秒以内」に見えてR17結合され、live跨ぎで発話が誤結合する
    // (実測: E2E V11でlive後のme finalが旧セグメントIDへ吸収)。live離脱で結合連続性を切る
    if (this.speakPhase === 'live' && phase !== 'live') {
      this.lastFinalByTrack.delete('me')
    }
    const previousPhase = this.speakPhase
    this.speakPhase = phase
    this.myPausedSinceMs = pauseStart(
      this.myPausedSinceMs,
      !routeMicFrame(phase, true).toMe,
      previousPhase,
      phase,
      Date.now()
    )
  }

  /** S1-12/S14-5: キャプチャ層(タップ/マイク)→ジャーナル。破棄コード禁止(R21) */
  private remoteIngest = this.newIngest()
  private meIngest = this.newIngest()
  private remoteFinalsEmitted = 0
  private meFinalsEmitted = 0
  private journalDropNotified = false
  /** S19-3: remote STTの音声クロックに加算する壁時計アンカー。維持は nextClockAnchorMs。 */
  private remoteClockAnchorMs: number | null = null
  /**
   * S43-4: meレーン(whisper)のSTT音声クロック→壁時計アンカー。
   * me STTセッションのstartMsは「そのセッションへ投入されたPCMの累積ms」で、
   * セッション再作成のたびに0へ戻り、speaking中のフレーム抑止(S7-4)でも壁時計から
   * 遅れる。remoteと同じく最初のイベントで壁時計へアンカーし、表示時刻を
   * S19-3/S35-3(Listen開始起点の壁時計経過)へ揃える。3クロック混在は
   * startMsソート表示(S1-13)でセッション跨ぎ割り込みとして可視化されていた
   */
  private myClockAnchorMs: number | null = null
  /** マイク/タップ無音の検知(製品機能): 経路退行・ミュート・入力設定ミスを画面で即可視化する */
  private silentInput = new SilentInputDetector()
  /** S40-1: 相手chは会議の沈黙が正当な無音なので、マイクより長い窓で見る */
  private remoteSilent = new SilentInputDetector(
    SILENT_INPUT_RMS,
    config.captureHealth.remoteSilentWindowMs
  )
  /** S40-1: 復帰なしで連続した無音窓の数(タップ再起動の発火条件) */
  private remoteSilentStreak = 0
  private remoteRepairCount = 0
  /** S40-1: タップの張り替え(index.tsが所有。会議中の自己修復) */
  private remoteRepair: (() => void) | null = null

  /** S40-1: 相手chが長時間デジタル無音のときにタップを再起動する経路を差し込む */
  setRemoteRepair(repair: (() => void) | null): void {
    this.remoteRepair = repair
  }

  private newIngest(): ChannelIngest {
    return new ChannelIngest(Math.ceil(config.journal.capacityMs / config.journal.frameMs))
  }

  private resetRemoteSessionAudioClock(): void {
    this.remoteSessionAudioClockMs = 0
    this.remoteLastFinalAudioEndMs = 0
    this.remoteAudioClockAnchors = []
  }

  private resetMySessionAudioClock(): void {
    this.mySessionAudioClockMs = 0
    this.myLastFinalAudioEndMs = 0
    this.myAudioClockAnchors = []
  }

  private replayUnacknowledgedAudio(track: 'remote' | 'me'): void {
    const sessionAudioClockMs =
      track === 'remote' ? this.remoteSessionAudioClockMs : this.mySessionAudioClockMs
    const lastFinalAudioEndMs =
      track === 'remote' ? this.remoteLastFinalAudioEndMs : this.myLastFinalAudioEndMs
    const unacknowledgedFrames = Math.ceil(
      Math.max(0, sessionAudioClockMs - lastFinalAudioEndMs) / config.journal.frameMs
    )
    const retentionFrames = Math.ceil(
      Math.min(config.listen.stt.failureReplayMs, config.journal.capacityMs) /
        config.journal.frameMs
    )
    const replayFrames = Math.min(unacknowledgedFrames, retentionFrames)
    const ingest = track === 'remote' ? this.remoteIngest : this.meIngest
    const replay = ingest.replayLast(replayFrames)
    if (replay.frames <= 0) {
      if (track === 'remote') this.remotePendingAudioStartMs = null
      else this.myPendingAudioStartMs = null
      return
    }
    const nowMeetingMs = Math.max(0, Date.now() - this.startedWallMs)
    const replayStartMs =
      replay.captureStartMs ??
      Math.max(0, nowMeetingMs - replay.frames * config.journal.frameMs)
    if (track === 'remote') {
      this.remotePendingAudioStartMs = replayStartMs
    } else {
      this.myPendingAudioStartMs = replayStartMs
    }
  }

  private rememberAudioBatch(
    track: 'remote' | 'me',
    frames: readonly Buffer[],
    droppedFrames: number
  ): void {
    if (frames.length === 0) return
    const remote = track === 'remote'
    const audioMs = remote ? this.remoteSessionAudioClockMs : this.mySessionAudioClockMs
    const pendingStartMs = remote ? this.remotePendingAudioStartMs : this.myPendingAudioStartMs
    // Journal overflow discards the oldest pending frames. Move the capture anchor to the
    // first frame that will actually reach STT instead of attributing it to discarded audio.
    const meetingMs =
      (pendingStartMs ?? Math.max(0, Date.now() - this.startedWallMs)) +
      droppedFrames * config.journal.frameMs
    const anchors = remote ? this.remoteAudioClockAnchors : this.myAudioClockAnchors
    const last = anchors.at(-1)
    const expectedMeetingMs = last
      ? last.meetingMs + (audioMs - last.audioMs)
      : Number.NaN
    if (
      !last ||
      Math.abs(meetingMs - expectedMeetingMs) > config.listen.crossLaneEcho.audioClockDiscontinuityMs
    ) {
      anchors.push({ audioMs, meetingMs })
      if (anchors.length > config.listen.crossLaneEcho.maxAudioClockAnchors) {
        anchors.splice(0, anchors.length - config.listen.crossLaneEcho.maxAudioClockAnchors)
      }
    }
    const batchMs = frames.reduce(
      (sum, frame) => sum + (frame.byteLength / 2 / config.listen.stt.sampleRate) * 1_000,
      0
    )
    if (remote) {
      this.remoteSessionAudioClockMs += batchMs
      this.remotePendingAudioStartMs = null
    } else {
      this.mySessionAudioClockMs += batchMs
      this.myPendingAudioStartMs = null
    }
  }

  /** 相手ch(システム出力タップ)。いかなるフェーズでも取り込む(R21/S4-2v3) */
  pushAudio(frame: ArrayBuffer): void {
    const now = Date.now()
    this.forceResumeStalePause(now)
    const pcm = Buffer.from(frame)
    this.crossLanePcm.push('remote', Math.max(0, now - this.startedWallMs), pcm)
    this.remoteRec?.push(pcm) // S35-8: remoteチャンネル録音(キュー投入のみ=ホットパス安全)
    if (this.remotePendingAudioStartMs === null) {
      this.remotePendingAudioStartMs = Math.max(0, Date.now() - this.startedWallMs)
    }
    this.remoteIngest.push(pcm, Math.max(0, now - this.startedWallMs))
    const samples = new Int16Array(frame)
    const rms = rmsInt16(samples)
    this.onInputLevel?.(rms)
    const remoteEvent = this.remoteSilent.observe(
      rms,
      (samples.length / 16000) * 1000
    )
    if (remoteEvent === 'silent') this.onRemoteSilentWindow()
    else if (remoteEvent === 'recovered') this.onRemoteRecovered()
    this.drainRemote()
  }

  /**
   * AEC/gain前の実マイク。capture callbackで即時呼び、その時点の録音同意だけを使う。
   * AECの最大200ms待ち後に録音状態を見直すと、同意前PCMが同意後WAVへ混入し得る。
   */
  pushMyRawAudio(rawFrame: ArrayBuffer): void {
    const now = Date.now()
    const micPcm = Buffer.from(rawFrame)
    this.micRec?.push(micPcm)
    this.crossLanePcm.push('me', Math.max(0, now - this.startedWallMs), micPcm)
  }

  /** 自分のAEC処理後フレーム(S7-4: idleかつListen中のみme書き起こしへ)。
   *  源はS33-4a以降mainのネイティブ取込セッション(旧: rendererのAUDIO_MIC_FRAME) */
  pushMyAudio(frame: ArrayBuffer): void {
    const now = Date.now()
    this.forceResumeStalePause(now)
    // recordingはSpeak、liveはS-V(音声)+S-T(書き言葉)が所有するためme-whisperへは流さない。
    if (!routeMicFrame(this.speakPhase, this.status.listening).toMe) return
    if (this.myPendingAudioStartMs === null) {
      this.myPendingAudioStartMs = Math.max(0, Date.now() - this.startedWallMs)
    }
    const pcm = new Int16Array(frame)
    const rms = rmsInt16(pcm)
    const micEvent = this.silentInput.observe(rms, (pcm.length / 16000) * 1000)
    if (micEvent === 'silent') {
      // 窓ごとに再送されるが、表示は状態の再掲なので同じ文面で構わない(復帰時に打ち消す)
      this.announceMessage('⚠ マイクから音声が届いていません(無音が続いています)。入力デバイスと音量をご確認ください')
    } else if (micEvent === 'recovered') {
      this.announceMessage('✓ マイク音声が回復しました')
    }
    this.meIngest.push(Buffer.from(frame), Math.max(0, now - this.startedWallMs))
    this.drainMy()
  }

  /** S1-12: ジャーナル→STTセッション。セッション死亡中は溜まり、復帰後に追い付く */
  private drainRemote(): void {
    if (!this.session || this.providerEffectsBlockedUntilProcessingCommit) return
    const { frames, dropped } = this.remoteIngest.take()
    if (dropped > 0) this.notifyJournalDrop(dropped)
    this.rememberAudioBatch('remote', frames, dropped)
    for (const f of frames) this.session.sendAudio(f)
  }

  private drainMy(): void {
    if (!this.mySession || this.providerEffectsBlockedUntilProcessingCommit) return
    const { frames, dropped } = this.meIngest.take()
    if (dropped > 0) this.notifyJournalDrop(dropped)
    this.rememberAudioBatch('me', frames, dropped)
    for (const f of frames) this.mySession.sendAudio(f)
  }

  /** ジャーナル溢れ(容量超の長時間障害)は黙って失わず欠落量を明示する(S1-12) */
  private notifyJournalDrop(droppedFrames: number): void {
    if (this.journalDropNotified) return
    this.journalDropNotified = true
    const seconds = Math.round((droppedFrames * config.journal.frameMs) / 1000)
    this.announceMessage(`⚠ 復帰が長引いたため約${Math.max(1, seconds)}秒分の音声を取りこぼしました`)
  }

  /** S14-5: ch別流量カウンタ(E2E V11とデバッグAPIが参照) */
  listenFlow(): {
    remote: IngestCounters & { finalsEmitted: number }
    me: IngestCounters & { finalsEmitted: number }
  } {
    return {
      remote: { ...this.remoteIngest.counters(), finalsEmitted: this.remoteFinalsEmitted },
      me: { ...this.meIngest.counters(), finalsEmitted: this.meFinalsEmitted }
    }
  }

  /**
   * S40-1(AP-26): 相手ch(タップ)の無音窓ごとの処理。
   *
   * 1本目=警告(会議アプリの出力・タップ経路の確認)。連続本数が閾値を超えたら
   * **タップを再起動**する(ヘルパーが生きたまま無音を流し続ける故障=exitしないので
   * systemTapの再起動機構では救えない)。再起動は会議中に音を落とすため上限付き。
   */
  private onRemoteSilentWindow(): void {
    this.remoteSilentStreak += 1
    if (this.remoteSilentStreak === 1) {
      this.announceMessage(
        '⚠ 会議音声が届いていません(無音が続いています)。タップ経路と会議アプリの出力をご確認ください'
      )
    }
    const { remoteRepairAfterWindows, maxRemoteRepairs } = config.captureHealth
    if (
      this.remoteRepair &&
      this.remoteSilentStreak >= remoteRepairAfterWindows &&
      this.remoteSilentStreak % remoteRepairAfterWindows === 0 &&
      this.remoteRepairCount < maxRemoteRepairs
    ) {
      this.remoteRepairCount += 1
      this.announceMessage(
        `会議音声のタップを再起動して復旧を試みます(自動修復 ${this.remoteRepairCount}/${maxRemoteRepairs})`
      )
      this.remoteRepair()
    }
  }

  /** S40-1: 音が戻ったら警告を打ち消す(古い警告が会議終了まで残るのを防ぐ) */
  private onRemoteRecovered(): void {
    if (this.remoteSilentStreak === 0) return
    this.remoteSilentStreak = 0
    this.announceMessage('✓ 会議音声が回復しました')
  }

  private forceResumeStalePause(nowMs: number): void {
    // R10: speak.ts側のフェーズウォッチドッグが先に働くのが正常系。ここはその保険なので、
    // フェーズごとの正当な最大滞留時間(recording=120s)より長い上限で判定する
    if (!shouldForceResume(this.myPausedSinceMs, nowMs, forceResumeLimitMs(this.speakPhase))) {
      return
    }
    this.forceResumedFromPhase = this.speakPhase
    this.speakPhase = 'idle'
    this.myPausedSinceMs = null
    this.onForceResume?.()
    this.announceMessage('通訳モードを自動復帰しました(取込停止タイムアウト)')
  }

  private async startRemoteSession(forceLocal = false): Promise<string> {
    // S32-1: 認識は全モード共通のApple SpeechAnalyzer。失敗時も別エンジンへ切り替えない
    const provider = createListenStt({
      diarize: true,
      notify: (m) => this.announceMessage(m),
      cloudProvider: this.cloudSttProvider,
      // S52-2: クラウド強制縮退中もApple認識を維持する(既存のforceLocal継ぎ目へ合流)
      forceLocal: forceLocal || this.cloudSttForcedLocal
    })
    const generation = ++this.remoteGeneration
    this.remoteClockAnchorMs = null
    this.resetRemoteSessionAudioClock()
    this.remoteSessionWasCloud = false
    this.remoteSessionSawSttEvent = false
    let errored = false
    const session = await provider.start({
      // S1-1/S1-6: 短い窓のauto誤判定を防ぐため、明示された会議言語をwhisperへ渡す。
      language: this.langs.meetingLang !== 'auto' ? this.langs.meetingLang : 'auto',
      // S62-5: 相手が自分の言語で話しても書き起こす(設定言語を優先し、聞き取れない区間だけ置換)
      secondaryLanguage: this.langs.myLang,
      showSecondaryDrafts: true,
      sampleRate: config.listen.stt.sampleRate,
      channel: 'remote', // S1-9: 相手ch専用プロセス(自分ch/Speakにブロックされない)
      onEvent: (e) => {
        if (generation !== this.remoteGeneration) return
        // S52-2: 転写イベントを1つでも受けたら「no-event連続エラー死」の予算は回復する
        this.remoteSessionSawSttEvent = true
        this.cloudSttNoEventStreak = 0
        this.onSttEvent(e, undefined, generation)
      },
      onError: (err) => {
        errored = true
        this.onRemoteSessionError(generation, err)
      }
    })
    if (errored || generation !== this.remoteGeneration) {
      await session.close()
      throw new Error(errored ? 'STTセッションが起動中に終了しました' : 'STT起動が中断されました')
    }
    this.session = session
    this.remoteProvidesTranslations = session.providesTranslations === true
    this.remoteAllowsProvisionalTranslation =
      session.capabilities?.volatileTranslation !== 'final-only'
    this.remoteStabilizationEnabled = usesClientTranscriptStabilization(provider.name)
    this.remoteSessionWasCloud = !isLocalSttProviderName(provider.name)
    // T131/CORE-0: どの起動経路から来ても、確立成功を単一の同期点として
    // retry timerと連続失敗予算をリセットする。片側だけのリセットを作らない。
    this.clearRemoteRetry()
    this.remoteRetryAttempts = 0
    this.remoteRetryExhausted = false
    return provider.name
  }

  private async startMySession(forceLocal = false): Promise<void> {
    const generation = ++this.myGeneration
    // S43-4: 新しいme STTセッションは音声クロックが0から数え直すため、アンカーを張り直す
    this.myClockAnchorMs = null
    this.resetMySessionAudioClock()
    let errored = false
    const provider = createListenStt({
      notify: (m) => this.announceMessage(m),
      cloudProvider: this.cloudSttProvider,
      // S52-2: 会議単位のクラウド強制縮退はmeレーンにも同様に効く
      forceLocal: forceLocal || this.cloudSttForcedLocal
    })
    this.mySessionWasCloud = false
    const session = await provider.start({
      // selfLanguageをme STTの唯一のhintとする。初回・言語切替・障害復帰・
      // provider切替の全経路がこの値からsessionを作り、別のsttHintを保持しない。
      language: this.langs.myLang,
      // S62-5: 自分が相手の言語で話しても書き起こす。providerは同一・auto・未導入を無視する
      ...(this.langs.meetingLang !== 'auto' ? { secondaryLanguage: this.langs.meetingLang } : {}),
      sampleRate: config.listen.stt.sampleRate,
      channel: 'my', // S1-9

      onEvent: (e) => {
        if (generation === this.myGeneration) this.onSttEvent(e, 'me', generation)
      },
      onError: (err) => {
        errored = true
        this.onMySessionError(generation, err)
      }
    })
    if (errored || generation !== this.myGeneration || !this.status.listening) {
      await session.close()
      throw new Error(errored ? '自分音声STTセッションが起動中に終了しました' : 'STT起動が中断されました')
    }
    this.mySession = session
    this.notifyCoreLanesIfChanged()
    this.myStabilizationEnabled = usesClientTranscriptStabilization(provider.name)
    this.mySessionWasCloud = !isLocalSttProviderName(provider.name)
    this.myProvidesTranslations = session.providesTranslations === true
    this.myAllowsProvisionalTranslation =
      session.capabilities?.volatileTranslation !== 'final-only'
  }

  private onRemoteSessionError(generation: number, err: Error): void {
    if (generation !== this.remoteGeneration) return
    // rewindより先に失敗世代を無効化する。close/flushに遅れて旧sessionのfinalが
    // 到着してもonEvent closureの世代guardでeffect 0となり、再送PCMと二重確定しない。
    this.remoteGeneration++
    this.remoteAssembler.flush()
    this.lastFinalByTrack.delete('remote')
    const failed = this.session
    this.session = null
    this.replayUnacknowledgedAudio('remote')
    this.resetRemoteSessionAudioClock()
    this.remoteProvidesTranslations = false
    this.remoteAllowsProvisionalTranslation = true
    void failed?.close().catch(() => {})
    this.sendStatus({ sttReady: false, message: `STTエラー: ${err.message}` })
    this.openSttGap(err.message)
    // S52-2: 「確立成功後、転写イベント0のままエラー死」はクォータ枯渇・支払失効等の
    // クラウド恒常故障の形。start失敗ベースの縮退(S32-1)では捕まらず、リトライが
    // 再びopenaiを選ぶ無限循環になり、試行ごとにジャーナル音声を失う。連続予算を
    // 超えたら会議の残りをローカルwhisperへ強制する(転写イベント受信で予算は回復)
    if (this.remoteSessionWasCloud && !this.remoteSessionSawSttEvent) {
      this.cloudSttNoEventStreak += 1
      if (
        !this.cloudSttForcedLocal &&
        this.cloudSttNoEventStreak >= config.listen.stt.retry.forceLocalAfterNoEventFailures
      ) {
        this.cloudSttForcedLocal = true
        this.setBoostDegraded('stt_forced_local')
        this.announceMessage(
          '⚠ クラウド文字起こしに連続して失敗したため、この会議はローカル文字起こしへ切り替えました'
        )
      }
    }
    this.scheduleRemoteRetry(false)
  }

  private onMySessionError(generation: number, err: Error): void {
    if (generation !== this.myGeneration) return
    this.myGeneration++
    this.myAssembler.flush()
    this.lastFinalByTrack.delete('me')
    const failed = this.mySession
    this.mySession = null
    this.replayUnacknowledgedAudio('me')
    this.resetMySessionAudioClock()
    this.myProvidesTranslations = false
    this.myAllowsProvisionalTranslation = true
    void failed?.close().catch(() => {})
    this.sendStatus({ message: `自分音声STTエラー: ${err.message}` })
  }

  private startHealthChecks(): void {
    this.stopHealthChecks()
    this.healthTimer = setInterval(() => this.checkSessionHealth(), HEALTH_CHECK_INTERVAL_MS)
  }

  private stopHealthChecks(): void {
    if (this.healthTimer) clearInterval(this.healthTimer)
    this.healthTimer = null
  }

  /** S1-12: 復帰は無期限。バックオフ(1s→30s上限)を挟みつつ試行を止めない */
  private checkSessionHealth(): void {
    if (!this.status.listening) return
    const now = Date.now()
    if (!this.mySession && !this.myRestarting && now >= this.myBackoff.nextAt) {
      void this.restartMySession()
    }
  }

  private noteRestartFailure(b: RestartBackoff): void {
    b.failures++
    b.nextAt = Date.now() + b.delayMs
    b.delayMs = Math.min(b.delayMs * 2, RESTART_BACKOFF_MAX_MS)
    // 連続失敗を黙って放置しない(字幕が出ないまま静かに死ぬ実地バグ対策)。試行は止めない
    if (b.failures >= 4 && !this.retryStrugglingNotified) {
      this.retryStrugglingNotified = true
      this.announceMessage(
        '⚠ STTの自動復帰に連続して失敗しています(再試行を継続中)。回復しない場合は設定からApple音声認識の言語データとマイク権限をご確認ください'
      )
    }
  }

  private noteRestartSuccess(b: RestartBackoff): void {
    b.failures = 0
    b.delayMs = RESTART_BACKOFF_MIN_MS
    b.nextAt = 0
    this.retryStrugglingNotified = false
  }

  private async restartRemoteSession(
    successMessage = 'STTセッションを自動復帰しました',
    forceLocal = false
  ): Promise<void> {
    try {
      const providerName = await this.startRemoteSession(forceLocal)
      if (!this.status.listening) return
      this.closeSttGap('recovered')
      this.sendStatus({
        sttReady: true,
        sttEngine: sttEngineLabel(providerName),
        message: successMessage
      })
      this.drainRemote()
    } catch (err) {
      if (!this.status.listening) return
      this.openSttGap((err as Error).message)
      this.sendStatus({ sttReady: false, message: `STT再起動失敗: ${(err as Error).message}` })
      this.scheduleRemoteRetry(forceLocal)
    }
  }

  private async startInitialRemoteSession(forceLocal = false): Promise<void> {
    const starting = this.startRemoteSession(forceLocal)
    const generation = this.remoteGeneration
    try {
      const providerName = await starting
      if (!this.status.listening || generation !== this.remoteGeneration) return
      this.closeSttGap('ready')
      this.sendStatus({
        sttReady: true,
        sttEngine: sttEngineLabel(providerName),
        message: undefined
      })
      this.drainRemote()
    } catch (err) {
      // A model-ready retry may already own the channel; an old start cannot unready it.
      if (!this.status.listening || generation !== this.remoteGeneration) return
      this.openSttGap((err as Error).message)
      this.sendStatus({
        sttReady: false,
        message: `音声認識の準備中です。録音は継続しています: ${(err as Error).message}`
      })
      this.scheduleRemoteRetry(forceLocal)
    }
  }

  private async startInitialMySession(forceLocal = false): Promise<void> {
    const starting = this.startMySession(forceLocal)
    const generation = this.myGeneration
    try {
      await starting
    } catch (err) {
      if (!this.status.listening || generation !== this.myGeneration) return
      this.mySession = null
      this.sendStatus({ message: `自分音声STTエラー: ${(err as Error).message}` })
    }
  }

  private scheduleRemoteRetry(forceLocal: boolean): void {
    if (!this.status.listening || this.remoteRetryTimer) return
    let delay = this.remoteRetryExhausted
      ? config.listen.stt.retry.exhaustedIntervalMs
      : config.listen.stt.retry.delaysMs[this.remoteRetryAttempts]
    if (delay === undefined && !this.remoteRetryExhausted) {
      this.remoteRetryExhausted = true
      const intervalSec = Math.round(config.listen.stt.retry.exhaustedIntervalMs / 1_000)
      this.sendStatus({
        sttReady: false,
        message: `音声認識を開始できません。録音は継続し、${intervalSec}秒ごとに自動で再試行を続けます。`
      })
      delay = config.listen.stt.retry.exhaustedIntervalMs
    }
    this.remoteRetryTimer = setTimeout(() => {
      this.remoteRetryTimer = null
      if (!this.remoteRetryExhausted) this.remoteRetryAttempts++
      void this.attemptScheduledRemoteRetry(forceLocal)
    }, delay)
  }

  private async attemptScheduledRemoteRetry(forceLocal: boolean): Promise<void> {
    if (!this.status.listening) return
    try {
      const providerName = await this.startRemoteSession(forceLocal)
      if (!this.status.listening) return
      this.closeSttGap('recovered')
      this.sendStatus({
        sttReady: true,
        sttEngine: sttEngineLabel(providerName),
        message: 'STTセッションを自動復帰しました'
      })
      this.drainRemote()
    } catch (err) {
      if (!this.status.listening) return
      this.sendStatus({ sttReady: false, message: `STT再起動失敗: ${(err as Error).message}` })
      this.scheduleRemoteRetry(forceLocal)
    }
  }

  private clearRemoteRetry(): void {
    if (this.remoteRetryTimer) clearTimeout(this.remoteRetryTimer)
    this.remoteRetryTimer = null
  }

  private openSttGap(reason: string): void {
    if (this.sttGapStartedAt !== null) return
    this.sttGapStartedAt = Date.now()
    this.logMeetingMeta({ event: 'stt_gap_started', at: this.sttGapStartedAt, reason })
  }

  private closeSttGap(reason: string): void {
    if (this.sttGapStartedAt === null) return
    const startedAt = this.sttGapStartedAt
    this.sttGapStartedAt = null
    this.logMeetingMeta({
      event: 'stt_gap_ended',
      at: Date.now(),
      startedAt,
      reason
    })
  }

  sttRetrySnapshot(): { attempts: number; exhausted: boolean } {
    return { attempts: this.remoteRetryAttempts, exhausted: this.remoteRetryExhausted }
  }

  sttGapSnapshot(): { open: boolean; startedAt: number | null } {
    return { open: this.sttGapStartedAt !== null, startedAt: this.sttGapStartedAt }
  }

  async retrySttManually(forceLocal = false): Promise<void> {
    this.clearRemoteRetry()
    this.remoteRetryAttempts = 0
    this.remoteRetryExhausted = false
    await this.attemptScheduledRemoteRetry(forceLocal)
  }

  private async restartMySession(
    successMessage: string | null = '自分音声STTセッションを自動復帰しました',
    forceLocal = false
  ): Promise<void> {
    this.myRestarting = true
    try {
      await this.startMySession(forceLocal)
      if (this.status.listening && successMessage) this.sendStatus({ message: successMessage })
      this.noteRestartSuccess(this.myBackoff)
      this.drainMy()
    } catch (err) {
      this.noteRestartFailure(this.myBackoff)
      if (this.status.listening) {
        this.sendStatus({ message: `自分音声STT再起動失敗: ${(err as Error).message}` })
      }
    } finally {
      this.myRestarting = false
    }
  }

  private onSttEvent(e: SttEvent, speaker?: 'me', callbackGeneration?: number): void {
    const eventWallMs = Date.now()
    const track: 'remote' | 'me' = speaker === 'me' ? 'me' : 'remote'
    const sourceGeneration =
      e.sessionGeneration ??
      callbackGeneration ??
      (track === 'remote' ? this.remoteGeneration : this.myGeneration)
    const id = scopedSegmentId(track, sourceGeneration, e.utteranceId)
    if (e.isFinal) {
      // providerがfinalで確定した位置は、本文が意味層gateで非表示に
      // なっても再送しない。現世代の投入済み音声時計を上限にし、異常値で
      // 未確定tailを飛び越さない。
      const sessionAudioClockMs =
        track === 'remote' ? this.remoteSessionAudioClockMs : this.mySessionAudioClockMs
      const acknowledgedEndMs = Math.min(
        sessionAudioClockMs,
        Math.max(0, e.startMs, e.endMs ?? e.startMs)
      )
      if (track === 'remote') {
        this.remoteLastFinalAudioEndMs = Math.max(
          this.remoteLastFinalAudioEndMs,
          acknowledgedEndMs
        )
      } else {
        this.myLastFinalAudioEndMs = Math.max(this.myLastFinalAudioEndMs, acknowledgedEndMs)
      }
    }
    if (speaker === 'me') this.myClockAnchorMs = nextClockAnchorMs(this.myClockAnchorMs, eventWallMs, e.startMs)
    else this.remoteClockAnchorMs = nextClockAnchorMs(this.remoteClockAnchorMs, eventWallMs, e.startMs)
    const gate = gateSttEvent(
      {
        speaker: speaker === 'me' ? 'me' : 'remote',
        isFinal: e.isFinal,
        text: e.text,
        lang: e.lang
      },
      this.langs.myLang,
      this.langs.meetingLang
    )
    if (process.env.JIDO_E2E === '1' && e.isFinal) {
      console.log(
        `[dbg] stt final track=${speaker ?? 'remote'} gate=${gate} lang=${e.lang} text="${e.text.slice(0, 80)}"`
      )
    }
    if (gate === 'drop') {
      if (e.isFinal) {
        this.removeTranscriptSegment(id)
      }
      return
    }
    // S45-2: 表示言語・翻訳ターゲットもゲートと同じラベル補正を通す
    // (ko誤ラベルのままだと原文言語表示と翻訳方向が狂う)
    const detectedLang = correctSttLang(normalizeLang(e.lang), e.text) ?? inferSupportedLang(e.text)
    // S1-13(v2)/S19-3/S43-4: 表示時刻は Listen 開始起点の壁時計経過。provider の音声クロックが
    // 発話の前後関係を持つので、それを壁時計へ写すアンカーを使う(下の updateClockAnchor が維持)。
    const clockAnchorMs = speaker === 'me' ? this.myClockAnchorMs : this.remoteClockAnchorMs
    const computedStartMs = e.startMs + (clockAnchorMs ?? 0) - this.startedWallMs
    const displayStartMs = e.isFinal ? computedStartMs : this.draftDisplayStartMs.get(id) ?? computedStartMs
    if (e.isFinal) this.draftDisplayStartMs.delete(id)
    else this.draftDisplayStartMs.set(id, displayStartMs)
    const displayEndMs =
      e.endMs === undefined ? undefined : e.endMs + (clockAnchorMs ?? 0) - this.startedWallMs
    const incoming: TranscriptSegment = {
      id,
      speaker: speaker ?? e.speaker ?? 'S1',
      lang:
        detectedLang ?? (speaker === 'me' ? this.langs.myLang : this.langs.meetingLang),
      text: e.text,
      isFinal: e.isFinal,
      startMs: displayStartMs,
      endMs: displayEndMs
    }
    const audioClockAnchors =
      track === 'remote' ? this.remoteAudioClockAnchors : this.myAudioClockAnchors
    const mappedAudioInterval = e.isFinal
      ? mapAudioClockInterval(audioClockAnchors, e.startMs, e.endMs ?? e.startMs)
      : null
    const audioTimeline: AudioTimelineTranscript | null =
      mappedAudioInterval !== null
        ? { id, text: e.text, ...mappedAudioInterval }
        : null

    const lastFinal = this.lastFinalByTrack.get(track) ?? null

    if (!e.isFinal) {
      // 原文は結合予定でも即時表示する。暫定行の削除はfinalの結合時に行う。
      if (!this.sendTranscript(incoming)) return
      // 結合中の速報訳は清書レーンを飽和させるため、従来どおり投入しない。
      if (!shouldMerge(lastFinal, incoming)) {
        // S44-1: 表示中のpartialへ速報訳を流す(providerが訳を供給するレーンは除く)
        const providerTranslations =
          track === 'remote' ? this.remoteProvidesTranslations : this.myProvidesTranslations
        const allowsProvisional = track === 'remote'
          ? this.remoteAllowsProvisionalTranslation
          : this.myAllowsProvisionalTranslation
        if (!providerTranslations && allowsProvisional && incoming.text.trim()) {
          for (const target of this.translationTargetsFor(incoming)) {
            this.provisional.offer(
              incoming.id,
              target,
              incoming.text,
              incoming.lang === 'auto' ? undefined : incoming.lang,
              track
            )
          }
        }
      }
      return
    }

    const verdict =
      track === 'remote'
        ? this.arbiter.judgeRemote(incoming.text, eventWallMs)
        : this.arbiter.judgeMe(incoming.text, eventWallMs)
    const crossLaneEcho =
      track === 'me' &&
      audioTimeline !== null &&
      this.isAcousticEcho(audioTimeline)
    if (process.env.JIDO_E2E === '1') {
      console.log(`[dbg] arbiter track=${track} verdict=${verdict} id=${id}`)
    }
    const dropByArbiter =
      track === 'remote' || audioTimeline === null
        ? verdict !== 'accept'
        : verdict === 'drop-echo'
    if (dropByArbiter || crossLaneEcho) {
      this.removeTranscriptSegment(id)
      return
    }

    if (track === 'remote' ? this.remoteStabilizationEnabled : this.myStabilizationEnabled) {
      // completed is only a provider turn boundary. Replace its raw partial
      // with the assembler's audio-time ordered tail draft.
      this.removeTranscriptSegment(id)
      if (audioTimeline) this.assemblyAudio[track].set(id, audioTimeline)
      else this.assemblyAudio[track].delete(id)
      ;(track === 'remote' ? this.remoteAssembler : this.myAssembler).add(incoming)
      return
    }

    this.commitAcceptedFinal(
      incoming,
      track,
      track === 'remote' ? this.remoteProvidesTranslations : this.myProvidesTranslations,
      eventWallMs,
      audioTimeline
    )
  }

  private commitAcceptedFinal(
    incoming: TranscriptSegment,
    track: 'remote' | 'me',
    pushTranslation: boolean,
    eventWallMs = Date.now(),
    audioTimeline: AudioTimelineTranscript | null = null
  ): void {
    const existing = this.sessionSegments.get(incoming.id)
    this.provisional.settle(incoming.id)
    if (existing && transcriptSourceKey(existing) === transcriptSourceKey(incoming)) return
    // A received final is an addressable original. Concatenation here loses the
    // identity needed by later corrections, provider translations and removals.
    const seg: TranscriptSegment = existing
      ? { ...incoming, translations: undefined, translationStates: undefined, translationOutcomes: undefined }
      : incoming

    this.lastFinalByTrack.set(track, seg)
    if (track === 'remote') this.remoteFinalsEmitted++
    else this.meFinalsEmitted++
    this.recordFinalSegment(seg)
    this.sendTranscript(seg)
    const rememberedAudio = this.rememberAudioTimelineFinal(track, seg, audioTimeline)
    if (track === 'remote') {
      this.rememberRemoteSegment(seg, eventWallMs)
      this.reconcileEarlierMeEcho(eventWallMs, rememberedAudio)
    }
    if (!pushTranslation) this.scheduleTranslation(seg)
    this.scheduleLiveMinutes()
  }

  private async flushAssemblers(issues: MeetingFinalizationIssue[]): Promise<MeetingFinalizationIssue[]> {
    return (await Promise.all([
      this.awaitProviderTerminal('remote-flush', () => this.remoteAssembler.flush(), 2_000, issues),
      this.awaitProviderTerminal('my-flush', () => this.myAssembler.flush(), 2_000, issues)
    ])).filter((issue): issue is MeetingFinalizationIssue => issue !== null)
  }

  private isAcousticEcho(audio: AudioTimelineTranscript): boolean {
    return isCrossLaneTranscriptEcho(audio, this.remoteAudioFinals, {
      containmentThreshold: config.listen.logArbiter.containmentThreshold,
      alignmentToleranceMs: config.listen.crossLaneEcho.alignmentToleranceMs,
      maxAcousticChecks: config.listen.crossLaneEcho.maxAcousticChecks
    }, (me, remote) => this.crossLanePcm.correlated(me, remote))
  }

  /** relay translation_resultを既存TranslationUpdate/ContextStoreへ写像する。 */
  private onPushTranslation(update: TranslationUpdate, lane: 'remote' | 'my'): void {
    const generation =
      update.sessionGeneration ?? (lane === 'remote' ? this.remoteGeneration : this.myGeneration)
    const segmentId = scopedSegmentId(lane, generation, update.segmentId)
    const mapped = {
      ...update,
      segmentId,
      state: update.state ?? (update.done ? ('done' as const) : ('running' as const))
    }
    this.sendTranslation(mapped)
    const segment = this.sessionSegments.get(segmentId)
    if (!segment) return
    const translated: TranscriptSegment = {
      ...segment,
      translations: update.text
        ? { ...segment.translations, [update.lang]: update.text }
        : segment.translations,
      translationStates: { ...segment.translationStates, [update.lang]: mapped.state }
    }
    this.recordFinalSegment(translated, update.done)
    if (update.done) {
      this.markTranslationOutcome(segmentId, update.lang, update.text
        ? { kind: 'translated', provider: 'relay-session', textBytes: Buffer.byteLength(update.text, 'utf8') }
        : { kind: 'failed', retryable: true, reason: 'invalid-output' })
    }
  }

  /**
   * 稼働中の2本のSTTセッションを閉じ、現在のモードで作り直す。
   * 「設定値を変えた」だけで旧cloud/local providerを残さないためのeffect boundary。
   */
  async restartSttForProviderChange(options: {
    readonly successMessage?: string
    readonly forceLocal?: boolean
    readonly deferAudioUntilProcessingCommit?: boolean
  } = {}): Promise<void> {
    const defer = options.deferAudioUntilProcessingCommit === true
    // AP-94: 非deferの再起動(Local復帰)は listening に関係なく hold を下ろす
    if (!defer) this.providerEffectsBlockedUntilProcessingCommit = false
    if (!this.status.listening) return
    this.providerEffectsBlockedUntilProcessingCommit = defer
    this.remoteAssembler.flush()
    this.myAssembler.flush()
    this.lastFinalByTrack.delete('remote')
    this.lastFinalByTrack.delete('me')
    const remote = this.session
    const my = this.mySession
    this.session = null
    this.mySession = null
    this.resetRemoteSessionAudioClock()
    this.resetMySessionAudioClock()
    this.remotePendingAudioStartMs = null
    this.myPendingAudioStartMs = null
    this.remoteProvidesTranslations = false
    this.remoteAllowsProvisionalTranslation = true
    this.myProvidesTranslations = false
    this.myAllowsProvisionalTranslation = true
    this.remoteGeneration++
    this.myGeneration++
    await Promise.all([
      this.awaitProviderTerminal('remote-flush', () => remote?.flush?.(), 2_000)
        .then(() => this.awaitProviderTerminal('remote-close', () => remote?.close(), 2_000)),
      this.awaitProviderTerminal('my-flush', () => my?.flush?.(), 2_000)
        .then(() => this.awaitProviderTerminal('my-close', () => my?.close(), 2_000))
    ])
    await Promise.all([
      this.restartRemoteSession(
        options.successMessage ?? 'クラウド利用枠が回復したためクラウド処理へ復帰しました',
        options.forceLocal
      ),
      this.restartMySession(null, options.forceLocal)
    ])
  }

  /** 観測用(AP-94 scenario test): hold が run 境界を越えて残っていないか。 */
  providerEffectsHeld(): boolean {
    return this.providerEffectsBlockedUntilProcessingCommit
  }

  /** Arm before provider refresh so translation/minutes cannot race STT setup. */
  holdProviderEffectsUntilProcessingCommit(): void {
    this.providerEffectsBlockedUntilProcessingCommit = true
  }

  /** Release only after the processing owner has published Boost active. */
  releaseProviderEffectsAfterProcessingCommit(): void {
    if (!this.providerEffectsBlockedUntilProcessingCommit) return
    this.providerEffectsBlockedUntilProcessingCommit = false
    this.drainRemote()
    this.drainMy()
    this.startNextTranslation('remote')
    this.startNextTranslation('me')
    if (this.pendingLiveMinutesRefresh !== 'none') {
      const pending = this.pendingLiveMinutesRefresh
      this.pendingLiveMinutesRefresh = 'none'
      this.scheduleLiveMinutes({ immediate: true, rebuild: pending === 'rebuild' })
    }
  }

  /**
   * S19-1(v2): 逆方向ガードの照合対象は相手の**原文のみ**。訳文は音声として
   * 再生されない(受信側はテキストのみ=R19)ためマイクへ混入し得ず、含めると
   * 「相手と同じ話題を同じ言語で話しただけ」のme発言が語彙重なりで誤爆する
   * (E2E V8で実証: 予算/金曜日/レビューの重なりでcontainment 0.61)
   */
  private rememberRemoteSegment(seg: TranscriptSegment, atMs: number): void {
    this.arbiter.rememberRemote(seg.text, atMs)
  }

  private rememberAudioTimelineFinal(
    track: 'remote' | 'me',
    seg: TranscriptSegment,
    incoming: AudioTimelineTranscript | null
  ): AudioTimelineTranscript | null {
    if (!incoming) return null
    const history = track === 'remote' ? this.remoteAudioFinals : this.meAudioFinals
    const existing = history.find((candidate) => candidate.id === seg.id)
    const remembered: AudioTimelineTranscript = {
      id: seg.id,
      text: seg.text,
      parts: incoming.parts,
      startMs: existing ? Math.min(existing.startMs, incoming.startMs) : incoming.startMs,
      endMs: existing ? Math.max(existing.endMs, incoming.endMs) : incoming.endMs
    }
    const next = history.filter((candidate) => candidate.id !== seg.id)
    next.push(remembered)
    const bounded = next.slice(-config.listen.crossLaneEcho.maxHistorySegments)
    if (track === 'remote') this.remoteAudioFinals = bounded
    else this.meAudioFinals = bounded
    return remembered
  }

  /**
   * システム音声がスピーカーからマイクへ回り込むと、me laneのfinalがremote laneより
   * 先に到着することがある。remote先着時と同じ判定を後着時にも適用して、到着順で
   * 重複表示の有無が変わらないようにする。
   */
  private reconcileEarlierMeEcho(
    eventWallMs: number,
    remoteAudio: AudioTimelineTranscript | null = null
  ): void {
    const candidate = this.lastFinalByTrack.get('me')
    const removeIds = new Set<string>()
    const candidateHasAudioTimeline =
      candidate !== undefined && this.meAudioFinals.some((entry) => entry.id === candidate.id)
    // ローカルSTT同士は音声区間を持つため、到着壁時計だけの旧判定へ戻さない。
    // 区間を持たないprovider eventだけ、既存S19のbounded wall-time判定へfallbackする。
    if (
      candidate &&
      (!remoteAudio || !candidateHasAudioTimeline) &&
      this.arbiter.judgeMe(candidate.text, eventWallMs) === 'drop-reverse'
    ) {
      removeIds.add(candidate.id)
    }
    if (remoteAudio) {
      for (const me of this.meAudioFinals) {
        if (
          isCrossLaneTranscriptEcho(me, [remoteAudio], {
            containmentThreshold: config.listen.logArbiter.containmentThreshold,
            alignmentToleranceMs: config.listen.crossLaneEcho.alignmentToleranceMs,
            maxAcousticChecks: config.listen.crossLaneEcho.maxAcousticChecks
          }, (candidate, reference) => this.crossLanePcm.correlated(candidate, reference))
        ) {
          removeIds.add(me.id)
        }
      }
    }
    for (const id of removeIds) this.removeAcceptedMeSegment(id)
  }

  /** The single write boundary for accepted originals and their derived translation state. */
  private recordFinalSegment(segment: TranscriptSegment, persist = true): void {
    this.sessionSegments.set(segment.id, segment)
    this.store.addSegment(segment)
    if (persist) this.meetingLog?.logUpsert(segment)
  }

  private removeAcceptedMeSegment(id: string): void { this.removeTranscriptSegment(id) }

  private removeTranscriptSegment(id: string): void {
    this.visibleDraftIds.delete(id)
    this.draftDisplayStartMs.delete(id)
    this.provisional.settle(id)
    for (const lane of Object.values(this.translationLanes)) {
      lane.pending = lane.pending.filter(work => work.segment.id !== id)
    }
    this.pendingTranslate.delete(`me:${id}`)
    this.pendingTranslate.delete(`remote:${id}`)
    const removed = this.sessionSegments.get(id)
    this.sessionSegments.delete(id)
    this.store.removeSegment(id)
    this.meetingLog?.logRemove(id)
    this.meAudioFinals = this.meAudioFinals.filter(candidate => candidate.id !== id)
    this.remoteAudioFinals = this.remoteAudioFinals.filter(candidate => candidate.id !== id)
    sendToWindow(this.win(), IPC.M2R.TRANSCRIPT_REMOVE, { id })
    if (removed) {
      const track = removed.speaker === 'me' ? 'me' : 'remote'
      if (this.lastFinalByTrack.get(track)?.id === id) {
        const previous = this.store.finalSegments().filter(segment =>
          (segment.speaker === 'me' ? 'me' : 'remote') === track).at(-1)
        if (previous) this.lastFinalByTrack.set(track, previous)
        else this.lastFinalByTrack.delete(track)
      }
      this.scheduleLiveMinutes()
    }
  }

  /** Lanes stay serial; live wins over backfill and backfill is newest-first. */
  private scheduleTranslation(
    seg: TranscriptSegment,
    origin: TranslationWorkOrigin = 'live'
  ): void {
    const targets = missingTranslationTargets(this.translationTargetsFor(seg), seg.translations)
    if (targets.length === 0) return
    this.markTranslationState(seg.id, targets, 'queued')
    const latest = this.sessionSegments.get(seg.id) ?? seg
    this.enqueueTranslation({
      segment: latest,
      track: latest.speaker === 'me' ? 'me' : 'remote',
      origin,
      threadGeneration: this.threadGeneration,
      languageRevision: this.languageRevision,
      sequence: this.translationSequence++,
      targets
    })
  }

  private enqueueTranslation(work: TranslationWork): void {
    const lane = this.translationLanes[work.track]
    lane.pending = enqueueTranslationWork(lane.pending, work)
    this.startNextTranslation(work.track)
  }

  private startNextTranslation(track: TranslationTrack): void {
    if (this.providerEffectsBlockedUntilProcessingCommit) return
    const lane = this.translationLanes[track]
    if (lane.running) return
    let next: TranslationWork | null = null
    while (!next && lane.pending.length > 0) {
      const selected = takeNextTranslationWork(lane.pending)
      lane.pending = selected.pending
      if (selected.work && this.isTranslationWorkCurrent(selected.work)) next = selected.work
    }
    if (!next) return
    lane.running = next
    void this.translate(next).finally(() => {
      if (lane.running !== next) return
      lane.running = null
      this.startNextTranslation(track)
    })
  }

  private activeTranslationWorks(): TranslationWork[] {
    return (Object.values(this.translationLanes) as TranslationLaneRuntime[]).flatMap((lane) => [
      ...(lane.running ? [lane.running] : []),
      ...lane.pending
    ])
  }

  private isTranslationWorkCurrent(work: TranslationWork): boolean {
    if (work.threadGeneration !== this.threadGeneration ||
      work.languageRevision !== this.languageRevision) return false
    const latest = this.sessionSegments.get(work.segment.id)
    return latest !== undefined && transcriptSourceKey(latest) === transcriptSourceKey(work.segment)
  }

  /** リアルタイム議事録の更新(発言確定からデバウンス。実行中はスキップし次回に回す) */
  /**
   * S30-13: 議事録の生成ペース。旧実装は確定のたびに4秒デバウンスで走らせており、
   * 会議中ずっとオンデバイスLLMが動いて端末が重くなっていた(ユーザー報告 2026-08-11)。
   * 開始直後は材料が乏しく幻覚も出やすいのでstartDelayMsだけ待ち、以後はintervalMsに
   * 1回だけ更新する。`force`はUIからの「今すぐ更新」・議事録書き出し前の最終更新用。
   */
  private scheduleLiveMinutes(options: { immediate?: boolean; rebuild?: boolean } = {}): void {
    if (this.standaloneSpeech) return
    if (!this.liveMinutes) return
    const cfg = config.liveMinutes
    const now = Date.now()
    const immediate = options.immediate === true
    const rebuild = options.rebuild === true
    const allowed = shouldGenerateLiveMinutes(
      {
        sinceStartMs: this.listenStartedAtMs === null ? 0 : now - this.listenStartedAtMs,
        sinceLastMs: now - this.lastLiveMinutesAtMs,
        force: immediate
      },
      cfg
    )
    if (!allowed) return
    // Continuous speech must not postpone an already scheduled update forever.
    if (this.liveTimer && !immediate) return
    if (this.liveTimer) clearTimeout(this.liveTimer)
    const threadGeneration = this.threadGeneration
    const generator = this.liveMinutes
    const stateExtractor = this.meetingStateExtractor
    const requestedDetail = this.minutesDetail
    const requestedLang = this.langs.myLang
    const languageRevision = this.languageRevision
    this.liveTimer = setTimeout(
      async () => {
        this.liveTimer = null
        if (threadGeneration !== this.threadGeneration) return
        if (this.providerEffectsBlockedUntilProcessingCommit) {
          if (rebuild || this.pendingLiveMinutesRefresh === 'none') {
            this.pendingLiveMinutesRefresh = rebuild ? 'rebuild' : 'project'
          }
          return
        }
        if (this.liveBusy) {
          // Keep one follow-up for source arriving while generation is running.
          if (rebuild || this.pendingLiveMinutesRefresh === 'none') {
            this.pendingLiveMinutesRefresh = rebuild ? 'rebuild' : 'project'
          }
          return
        }
        this.liveBusy = true
        const source = this.store.sourceSnapshot()
        this.lastLiveMinutesAtMs = Date.now()
        try {
          const live = await generator.update(requestedLang, requestedDetail, {
            // S49: 定期更新は未変更chunkを再利用し、全体更新は全chunkを再生成する。
            rebuild
          })
          if (threadGeneration !== this.threadGeneration || generator !== this.liveMinutes) return
          if (!this.store.sourceIsCurrent(source)) {
            this.pendingLiveMinutesRefresh = 'project'
            return
          }
          // 生成中に粒度が変わった旧結果をpushすると、rendererの選択を巻き戻す。
          if (requestedDetail !== this.minutesDetail || requestedLang !== this.langs.myLang ||
            languageRevision !== this.languageRevision) return
          this.liveMinutesSnapshot = live
          sendToWindow(this.win(), IPC.M2R.LIVE_MINUTES, live)
          await stateExtractor?.update(this.langs.myLang)
        } catch {
          if (threadGeneration === this.threadGeneration && !this.store.sourceIsCurrent(source)) {
            this.pendingLiveMinutesRefresh = 'project'
          }
          // 一時的な生成エラーは次の更新に任せる
        } finally {
          if (threadGeneration === this.threadGeneration) {
            this.liveBusy = false
            if (this.pendingLiveMinutesRefresh !== 'none') {
              const pending = this.pendingLiveMinutesRefresh
              this.pendingLiveMinutesRefresh = 'none'
              this.scheduleLiveMinutes({ immediate: true, rebuild: pending === 'rebuild' })
            }
          }
        }
      },
      immediate ? 0 : cfg.quietMs
    )
  }

  /**
   * S66-2: one-action retry of a failed translation. The transition (failed→queued) is decided by
   * the shared pure function; main only re-submits that segment×language on its original lane
   * (`remote`/`me`, same `lang`, same translator selection). Done/in-flight/unknown are no-ops.
   * Capture is untouched (CORE-2) and the other lane keeps running (CORE-1).
   */
  retryTranslation(request: unknown): TranslationRetryResult {
    const parsed = parseTranslationRetryRequest(request)
    if (!parsed) return { kind: 'noop', because: 'invalid_request' }
    const decision = decideTranslationRetry(this.sessionSegments.get(parsed.segmentId), parsed.lang)
    if (decision.kind === 'noop') return decision
    // The S52-4 auto-drain must not re-submit the same segment a second time.
    this.pendingTranslate.delete(`${decision.track}:${decision.segment.id}`)
    this.markTranslationState(decision.segment.id, [decision.lang], 'queued')
    this.enqueueTranslation({
      segment: this.sessionSegments.get(decision.segment.id) ?? decision.segment,
      track: decision.track,
      origin: 'live',
      threadGeneration: this.threadGeneration,
      languageRevision: this.languageRevision,
      sequence: this.translationSequence++,
      targets: [decision.lang]
    })
    return { kind: 'retry', segmentId: decision.segment.id, lang: decision.lang }
  }

  /** S49: UIの「全体を更新」・粒度変更時に先頭から即時再生成する。 */
  refreshLiveMinutesNow(detail?: unknown): boolean {
    if (this.standaloneSpeech) return false
    const detailChanged = isMinutesDetail(detail) && detail !== this.minutesDetail
    if (isMinutesDetail(detail)) this.minutesDetail = detail
    if (!this.liveMinutes) return false
    this.scheduleLiveMinutes({ immediate: true, rebuild: !detailChanged })
    return true
  }

  /** 翻訳器の初期化前に確定したセグメント(準備でき次第再翻訳する) */
  private pendingTranslate = new Map<string, TranslationWork>()

  /**
   * 保留セグメント(翻訳器未初期化・S52-4 retryable失敗)の再スケジュール。
   * refreshProvidersと自動リトライタイマーが同じ処理を共有する(CORE-0)
   */
  private drainPendingTranslations(): void {
    if (this.pendingTranslate.size === 0) return
    const pending = [...this.pendingTranslate.values()]
    this.pendingTranslate.clear()
    for (const work of pending) {
      if (!this.isTranslationWorkCurrent(work) || !this.translatorFor(work.track)) continue
      const latest = this.sessionSegments.get(work.segment.id)
      if (!latest) continue
      const targets = missingTranslationTargets(work.targets, latest.translations)
      if (targets.length === 0) continue
      this.markTranslationState(latest.id, targets, 'queued')
      this.enqueueTranslation({
        ...work,
        segment: latest,
        sequence: this.translationSequence++,
        targets
      })
    }
  }

  /**
   * S52-4: retryable失敗をpendingへ積んだ契機で、有界の単一タイマーを張って自動drainする。
   * 旧実装はdrain契機がrefreshProviders・言語変更しかなく、API瞬断が回復しても字幕訳が
   * failedのまま残り、停止時に会議全体がterminal-translation-failedになっていた。
   * 再失敗すればtranslateのcatchが再びここを呼ぶ(タイマーは常に1本)。
   */
  private schedulePendingTranslateRetry(): void {
    if (this.pendingTranslateRetryTimer) return
    const threadGeneration = this.threadGeneration
    this.pendingTranslateRetryTimer = setTimeout(() => {
      this.pendingTranslateRetryTimer = null
      // 世代ガード: 会議跨ぎ・リセット跨ぎ・停止後の発火は遮断する
      if (threadGeneration !== this.threadGeneration || !this.status.listening) return
      this.drainPendingTranslations()
    }, config.listen.translator.pendingRetryMs)
  }

  private translationTargetsFor(seg: TranscriptSegment): Lang[] {
    const meetingTarget =
      this.langs.meetingLang !== 'auto'
        ? this.langs.meetingLang
        : seg.speaker === 'me'
          ? 'en'
          : undefined
    return translationTargets(seg.lang, this.langs.myLang, meetingTarget)
  }

  private async translate(work: TranslationWork): Promise<void> {
    if (!this.isTranslationWorkCurrent(work)) return
    const seg = work.segment
    // S45-1: 清書もch別レーン(同時発話で相手chの字幕を待たせない)
    const translator = this.translatorFor(work.track)
    if (!translator) {
      this.pendingTranslate.set(`${work.track}:${seg.id}`, work)
      return
    }
    const latestAtStart = this.sessionSegments.get(seg.id)
    if (!latestAtStart) return
    const targets = missingTranslationTargets(
      work.targets,
      latestAtStart.translations
    )
    if (targets.length === 0) return
    this.markTranslationState(seg.id, targets, 'running')

    const acc: Partial<Record<Lang, string>> = {}
    // R12/R13: 当会議のローリング文脈+過去会議の蒸留プロファイルを翻訳文脈に使う。
    // S2-11: プロファイル用語集はターゲット言語と両立する訳語に絞って注入する
    const rolling = this.store.promptContext(config.context.promptMaxTokens)
    await Promise.all(
      targets.map(async (target) => {
        const context = [this.profileSectionFor(target), rolling].filter(Boolean).join('\n\n')
        try {
          if (process.env.JIDO_E2E === '1') console.log(`[dbg] translate start ${seg.id}->${target}`)
          let text = ''
          for await (const delta of translator.translateStream({
            text: seg.text,
            targetLang: target,
            sourceLang: seg.lang === 'auto' ? undefined : seg.lang,
            // S49-6: 相手`auto`(移行互換)でも原文は会議の言語ペアに限られる。全対応言語での
            // 端末内判定は短文を別言語へ誤判定し、未導入ペアで落ちる(AP-105)。
            ...(seg.lang === 'auto' ? { sourceCandidates: [this.langs.meetingLang, this.langs.myLang] } : {}),
            mode: 'subtitle',
            context
          })) {
            if (!this.isTranslationWorkCurrent(work)) return
            text += delta
            this.sendTranslation({
              segmentId: seg.id,
              lang: target,
              text,
              done: false,
              state: 'running'
            })
          }
          if (!this.isTranslationWorkCurrent(work)) return
          if (!text.trim()) throw new Error('translation-invalid-output')
          acc[target] = text
          if (process.env.JIDO_E2E === '1')
            console.log(`[dbg] translate done ${seg.id}->${target} len=${text.length}`)
          this.sendTranslation({
            segmentId: seg.id,
            lang: target,
            text,
            done: true,
            state: 'done'
          })
          this.markTranslationState(seg.id, [target], 'done')
          this.markTranslationOutcome(seg.id, target, {
            kind: 'translated', provider: translator.name || 'translator-adapter', textBytes: Buffer.byteLength(text, 'utf8')
          })
        } catch (err) {
          if (!this.isTranslationWorkCurrent(work)) return
          if (process.env.JIDO_E2E === '1')
            console.log(`[dbg] translate FAIL ${seg.id}->${target}:`, err)
          this.sendStatus({ message: `翻訳エラー(${target}): ${(err as Error).message}` })
          this.markTranslationState(seg.id, [target], 'failed')
          const outcome = classifyTranslationFailure(err)
          this.markTranslationOutcome(seg.id, target, outcome)
          if (outcome.retryable) {
            const current = this.sessionSegments.get(seg.id)
            if (current) this.pendingTranslate.set(`${work.track}:${seg.id}`, {
              ...work,
              segment: current
            })
            this.schedulePendingTranslateRetry() // S52-4: 回復時に自動で再翻訳する
          }
        }
      })
    )
    if (!this.isTranslationWorkCurrent(work)) return
    // 実行中に原文が伸長された旧結果で、最新のContextStoreを巻き戻さない。
    const latest = this.sessionSegments.get(seg.id)
    if (latest && latest.text === seg.text) {
      const translated = { ...latest, translations: { ...latest.translations, ...acc } }
      this.recordFinalSegment(translated)
    }
  }

  /**
   * 文字起こし全文+議事録のMarkdownを生成して保存する(docs/ARCHITECTURE.md §11)。
   * 保存先は登録フォルダ(未登録なら選択ダイアログ→記憶)。S5-1 v2: Inkdown連携は廃止。
   */
  async exportMinutes(): Promise<MinutesExportResult> {
    const segs = structuredClone(this.store.finalSegments())
    const brief = structuredClone(this.store.brief)
    const langs = { ...this.langs }
    const cache = this.minutesCache
    if (segs.length === 0) return { ok: false, error: '文字起こしがまだありません' }

    // Saving joins existing source work; do not launch a second live rebuild.
    this.sendStatus({ message: '詳細議事録を生成中…' })
    let minutes = ''
    const llm = await getLlm('minutes')
    if (llm) {
      try {
        minutes = await new MinutesGenerator(llm, { cache, minutesTranslator: this.minutesTranslator }).generate(
          segs,
          brief,
          langs.myLang,
          EXPORTED_MINUTES_DETAIL
        )
      } catch (err) {
        minutes = `> ⚠️ 議事録の自動生成に失敗: ${(err as Error).message}`
      }
    } else {
      minutes = '> ⚠️ LLM未設定のため要約は生成されていません(文字起こしのみ)'
    }

    const now = new Date()
    const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    const titleBase = `${stamp} ${brief.agenda || '会議議事録'} ${pad2(now.getHours())}${pad2(now.getMinutes())}`

    const durationMin = Math.max(1, Math.round((segs.at(-1)?.endMs ?? 0) / 60000))

    const participants = brief.participants
    const body = [
      `# ${titleBase}`,
      '',
      `- 日時: ${stamp} ${pad2(now.getHours())}:${pad2(now.getMinutes())}(所要 約${durationMin}分)`,
      `- 言語: 相手=${LANG_LABEL[langs.meetingLang]} / 自分=${LANG_LABEL[langs.myLang]}`,
      ...(participants ? [`- 参加者: ${participants}`] : []),
      '',
      renderMinutesWithTranscript(minutes, segs),
      ''
    ].join('\n')

    try {
      const dir = await this.resolveMinutesFolder()
      if (!dir) {
        this.sendStatus({ message: '議事録の保存をキャンセルしました' })
        return { ok: false, error: '保存先フォルダが選択されませんでした' }
      }
      const path = saveMinutesToFolder(dir, titleBase, body)
      this.sendStatus({ message: `詳細議事録を保存しました → ${path}` })
      // R13: 会議終了ごとに議事録からプロファイルを蒸留(非同期・失敗は無害)。
      // S30-15: 蒸留は専用レーン(議事録生成と同じプロセスで直列化させない)
      if (llm) {
        void (async () => {
          try {
            const distillLlm = await getLlm('distill')
            if (!distillLlm) return
            const dir = app.getPath('userData')
            // R23/CORE-5: 実際の言語ペアを渡す(既定ja→enを埋め込まない)
            saveProfile(
              dir,
              await distillProfile(distillLlm, body, loadProfile(dir), {
                source: langs.myLang,
                target: langs.meetingLang === 'auto' ? 'en' : langs.meetingLang
              })
            )
          } catch {
            // 蒸留失敗は次回の会議に持ち越すだけ
          }
        })()
      }
      return { ok: true, path }
    } catch (err) {
      const error = `議事録の保存に失敗: ${(err as Error).message}`
      this.sendStatus({ message: error })
      return { ok: false, error }
    }
  }

  /**
   * S5-2: 発言ログだけを書き出す。議事録生成(LLM・数十秒)を経ず、確定セグメントを
   * 時系列Markdownで登録フォルダへ即時保存する。保存先の解決は詳細議事録と同じ。
   */
  async exportTranscript(): Promise<MinutesExportResult> {
    const segs = structuredClone(this.store.finalSegments())
    const brief = structuredClone(this.store.brief)
    const langs = { ...this.langs }
    const language = resolveUiLanguage(loadSettings({ deferOpenAiCredential: true }).uiLanguage, app.getLocale())
    const t = uiText.bind(null, language)
    if (segs.length === 0) return { ok: false, error: t('文字起こしがまだありません', 'There is no transcript yet') }

    const now = new Date()
    const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    const clock = `${pad2(now.getHours())}${pad2(now.getMinutes())}`
    const titleBase = `${stamp} ${brief.agenda || t('発言ログ', 'Transcript')} ${clock}`
    const durationMin = Math.max(1, Math.round((segs.at(-1)?.endMs ?? 0) / 60000))
    const body = renderTranscriptDocument({
      title: titleBase,
      metaLines: [
        t(`日時: ${stamp} ${pad2(now.getHours())}:${pad2(now.getMinutes())}(所要 約${durationMin}分)`,
          `Date: ${stamp} ${pad2(now.getHours())}:${pad2(now.getMinutes())} (about ${durationMin} min)`),
        t(`言語: 相手=${LANG_LABEL[langs.meetingLang]} / 自分=${LANG_LABEL[langs.myLang]}`,
          `Languages: them=${LANG_LABEL[langs.meetingLang]} / me=${LANG_LABEL[langs.myLang]}`),
        ...(brief.participants ? [t(`参加者: ${brief.participants}`, `Participants: ${brief.participants}`)] : [])
      ]
    }, segs)

    try {
      const dir = await this.resolveMinutesFolder()
      if (!dir) {
        this.sendStatus({ message: t('発言ログの保存をキャンセルしました', 'Transcript export cancelled') })
        return { ok: false, error: t('保存先フォルダが選択されませんでした', 'No destination folder was chosen') }
      }
      const path = saveMinutesToFolder(dir, `${titleBase} ${t('発言ログ', 'transcript')}`, body)
      this.sendStatus({ message: t(`発言ログを保存しました → ${path}`, `Transcript saved → ${path}`) })
      return { ok: true, path }
    } catch (err) {
      const error = t(`発言ログの保存に失敗: ${(err as Error).message}`, `Transcript export failed: ${(err as Error).message}`)
      this.sendStatus({ message: error })
      return { ok: false, error }
    }
  }

  /** 登録フォルダを返す。未登録/消失時は選択ダイアログを出して記憶する */
  private async resolveMinutesFolder(): Promise<string | null> {
    const settings = loadSettings({ deferOpenAiCredential: true })
    if (settings.minutesFolder && existsSync(settings.minutesFolder)) {
      return settings.minutesFolder
    }
    const language = resolveUiLanguage(settings.uiLanguage, app.getLocale())
    const opts = {
      title: uiText(language, '議事録の保存先フォルダを選択(次回から記憶されます)', 'Choose a folder for minutes (remembered for next time)'),
      defaultPath: settings.minutesFolder || homedir(),
      buttonLabel: uiText(language, 'ここに保存する', 'Save here'),
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
    }
    const win = this.win()
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const dir = res.canceled ? null : (res.filePaths[0] ?? null)
    if (dir) saveSettings(
      { ...settings, minutesFolder: dir },
      { updateOpenAiCredentialCache: false }
    )
    return dir
  }

  private sendTranslation(u: TranslationUpdate): void {
    sendToWindow(this.win(), IPC.M2R.TRANSLATION, u)
  }

  private sendTranscript(segment: TranscriptSegment): boolean {
    if (!segment.isFinal && this.sessionSegments.has(segment.id)) return false
    if (segment.isFinal) this.visibleDraftIds.delete(segment.id)
    else this.visibleDraftIds.add(segment.id)
    sendToWindow(this.win(), IPC.M2R.TRANSCRIPT, segment)
    return true
  }

  private markTranslationState(
    segmentId: string,
    targets: Lang[],
    state: 'queued' | 'running' | 'done' | 'failed'
  ): void {
    const current = this.sessionSegments.get(segmentId)
    if (!current) return
    const translationStates = { ...current.translationStates }
    for (const target of targets) translationStates[target] = state
    const updated = { ...current, translationStates }
    this.recordFinalSegment(updated, false)
    // S42-1(AP-33): mainのstoreは訳文本文を持たないことがある(結合直後・全target完了前)。
    // ここでTRANSCRIPT全量を再送すると、own-propertyのtranslations:undefinedが
    // rendererのスプレッドマージで到着済みの訳文を消す。状態だけをTRANSLATIONで届ける
    for (const target of targets) {
      this.sendTranslation({ segmentId, lang: target, text: '', done: state === 'done', state })
    }
  }

  private markTranslationOutcome(segmentId: string, target: Lang, outcome: TranslationTerminalOutcome): void {
    const current = this.sessionSegments.get(segmentId)
    if (!current) return
    const updated: TranscriptSegment = {
      ...current,
      translationOutcomes: { ...current.translationOutcomes, [target]: outcome }
    }
    this.recordFinalSegment(updated)
    this.sendTranslation({
      segmentId,
      lang: target,
      text: '',
      done: outcome.kind === 'translated',
      state: outcome.kind === 'translated' ? 'done' : 'failed',
      outcome
    })
  }

  /**
   * S33-4a: listening遷移の購読口(mainのMicSessionControllerが取込区間の判定に使う)。
   * IPC経由のstatus購読(renderer)と違い、E2EのdebugServer(/listen-start=listen.start直呼び)
   * でも必ず発火する。停止だけは入力受付を閉じる前に同期で呼び、capture停止と
   * AEC pending返却を完了する。開始は受付を開いた後に呼ぶ。
   */
  onListeningChange?: (listening: boolean) => void
  /** Content-free input activity, independent of STT completion. */
  onInputLevel?: (rms: number) => void
  /**
   * AP-97: core lane(STT ready / 議事録 LLM)の事実が変わったときの購読口。BoostRuntime が Personal の
   * cloud session 確立を「一回きりの判定」でなく事実の流れとして待つために使う。内容は渡さない(pull で読む)
   */
  onCoreLanesChanged?: () => void

  private sendStatus(patch: Partial<AppStatus>): void {
    const wasListening = this.status.listening
    const publicPatch: Partial<AppStatus> = { ...patch }
    if (Object.prototype.hasOwnProperty.call(patch, 'message')) {
      publicPatch.notice = patch.systemIssue ? undefined : toPublicStatusNotice(patch.message)
      publicPatch.message = undefined
    }
    if (Object.keys(publicPatch).length > 0 && Object.entries(publicPatch).every(
      ([key, value]) => Object.is(this.status[key as keyof AppStatus], value)
    )) return
    const stopping = wasListening && publicPatch.listening === false
    try {
      if (stopping) this.onListeningChange?.(false)
    } finally {
      // The hook can publish mic/device status. Merge the latest status after that re-entry.
      this.status = { ...this.status, ...publicPatch }
    }
    if (!stopping && this.status.listening !== wasListening) this.onListeningChange?.(this.status.listening)
    sendToWindow(this.win(), IPC.M2R.STATUS, this.status)
    this.notifyCoreLanesIfChanged()
  }

  /**
   * AP-97 / 実行時探索器 T3: lane(相手/自分 STT・翻訳・議事録)は pull の事実なので、変わったことを
   * 誰も言わないと Boost 側の公開状態が古いまま残る(例: 稼働中に自分音声 STT が落ちても boost_active のまま)。
   * 実際の snapshot を比較して、変化したときだけ通知する。
   */
  private notifyCoreLanesIfChanged(): void {
    if (!this.onCoreLanesChanged) return
    const snapshot = JSON.stringify(this.processingLaneSnapshot())
    if (snapshot === this.lastCoreLanesSnapshot) return
    this.lastCoreLanesSnapshot = snapshot
    this.onCoreLanesChanged()
  }

  /** renderer初期化時に現在状態を送る */
  announce(): void {
    this.sendStatus({})
  }

  /** 他モジュール(ホットキー等)からのステータスメッセージ表示 */
  announceMessage(message: string): void {
    this.sendStatus({ message })
  }

  /** User-safe issue channel. Never pass raw Error.message or a filesystem path. */
  setSystemIssue(systemIssue: AppSystemIssue | undefined): void {
    this.sendStatus({ systemIssue, notice: undefined, message: undefined })
  }

  /** User-visible processing truth. All mode surfaces consume this union. */
  setProcessingState(processingState: MeetingProcessingState): void {
    this.sendStatus({ processingState })
  }

  /** AP-103: 同時通訳の開始ゲートの現在値。スイッチの有効表示はこれと processingState の両方から導く */
  setSimultaneousGuard(simultaneousGuard: import('@shared/translationGuard').TranslationFeatureAvailability): void {
    const current = this.status.simultaneousGuard
    if (current && JSON.stringify(current) === JSON.stringify(simultaneousGuard)) return
    this.sendStatus({ simultaneousGuard })
  }

  /**
   * S31-1: 通訳キーのグローバル監視が生きているかを通知する。
   * falseならrendererはキーバッジを実効フォールバック(⌥Space)へ倒す
   */
  setPttFallbackReady(pttFallbackReady: boolean): void {
    this.sendStatus({ pttFallbackReady })
  }

  setPttReady(pttReady: boolean): void {
    this.sendStatus({ pttReady })
  }

  /** 通訳モード区間の実マイク名を通知(S4-3。null=通常時) */
  setInterpreterMic(realMicLabel: string | null): void {
    this.sendStatus({ realMicLabel })
  }

  /** システム既定入力のデバイス名を通知(表示用。追従判定はmainのMicSessionController) */
  setSystemMic(systemMicLabel: string | null): void {
    this.sendStatus({ systemMicLabel })
  }

  /** S33-4a/S25: いま実際に取込中のマイク名(表示用。null=取込停止) */
  setActiveMic(activeMicLabel: string | null): void {
    this.sendStatus({ activeMicLabel })
  }

  /** S33-4a/S25: 検出済み仮想マイクのCoreAudio名(表示用。null=未検出) */
  setVirtualMic(virtualMicLabel: string | null): void {
    this.sendStatus({ virtualMicLabel })
  }

  // 旧setDebugAudioCapture(renderer worklet出力タップの有効化)はS33-4bで撤去:
  // デバッグ録音(dbg-vmic)はmainのネイティブ取込で完結し、rendererへの指示が不要になった

  private speakSegmentStarts = new Map<string, number>()
  /** S35: 録音区間つきfinalで凍結したendMs(S4-6送達補正で決着時刻まで伸ばさない) */
  private speakSegmentEnds = new Map<string, number>()
  /** S19-4: 一度採択したS-T finalのID。S17-9マージ再emitを再審査しない */
  private acceptedSpeakFinalIds = new Set<string>()
  /** S17-9: S-T由来meセグメントの表示時刻アンカー(Listen開始時の壁時計) */
  private startedWallMs = 0

  /**
   * 自分のAI発話を発言ログ・議事録へ記録する(Speakパイプラインから)。
   * source=元の母語発話、spoken=会議へ流した訳文。idはSpeak側の採番で、
   * S4-6の送達補正は再生決着後に**同じidで再度呼ばれ**、本文を実送出内容へ上書きする
   */
  addSpeakSegment(
    id: string,
    source: string,
    spoken: string,
    window?: { startWallMs: number; endWallMs: number },
    speechOutcome?: SpeechTerminalOutcome,
    translationFailure?: TranslationFailure
  ): void {
    this.addSpeakTranscript({ id, source, spoken, isFinal: true, window, speechOutcome, translationFailure })
  }

  /** S17-5: S-Tのpartial/finalをListen transcriptと同じIPC/store経路に合流する。 */
  addSpeakTranscript(draft: SpeakTranscriptDraft): void {
    const source = draft.source.trim() || draft.spoken.trim()
    if (!source) return
    const spoken = draft.spoken.trim()
    const now = Date.now()
    // S19-4: 審査は「初回のfinal」だけ。S17-9のマージ再emit(採択済みIDのspoken追記)を
    // 再審査すると、相手がユーザーの言葉を繰り返した直後に採択済みセグメントごと
    // 削除される(会話では頻出パターン)。一度採択したIDは以後の更新を素通しする。
    // 翻訳失敗した明示送話も保持する。復唱をecho扱いで消すと再試行元を失う。
    if (
      draft.isFinal &&
      !draft.translationFailure &&
      !this.acceptedSpeakFinalIds.has(draft.id) &&
      this.arbiter.judgeMe(source, now) !== 'accept'
    ) {
      this.speakSegmentStarts.delete(draft.id)
      this.speakSegmentEnds.delete(draft.id)
      this.removeTranscriptSegment(draft.id)
      return
    }
    if (draft.isFinal) this.acceptedSpeakFinalIds.add(draft.id)
    // S17-9: 表示時刻はListen開始からの経過実時間(壁時計)。旧実装の
    // 「前セグメントのendMs連鎖」は初段0起点のため全行00:00になっていた。
    // S35 Phase2: endMsは実尺(逐次発話=録音区間で凍結/S-T=現在時刻まで)。
    // 会議相対msから録音チャンクへのオフセット参照(S35-4)がこの実尺を前提にする
    const nowRelMs = this.startedWallMs > 0 ? now - this.startedWallMs : 0
    const times = resolveSpeakTimes({
      isFinal: draft.isFinal,
      nowRelMs,
      knownStartMs: this.speakSegmentStarts.get(draft.id),
      frozenEndMs: this.speakSegmentEnds.get(draft.id),
      window:
        draft.window && this.startedWallMs > 0
          ? {
              startRelMs: Math.max(0, draft.window.startWallMs - this.startedWallMs),
              endRelMs: Math.max(0, draft.window.endWallMs - this.startedWallMs)
            }
          : undefined
    })
    this.speakSegmentStarts.set(draft.id, times.startMs)
    if (times.freezeEndMs) this.speakSegmentEnds.set(draft.id, times.endMs)
    const spokenLang = this.langs.meetingLang === 'auto' ? 'en' : this.langs.meetingLang
    // S66-2: a re-emission of the same id (S4-6 delivery correction) must not wipe translation
    // state that a retry produced after the utterance was spoken.
    const previous = draft.isFinal ? this.sessionSegments.get(draft.id) : undefined
    const spokenTranslation = spoken && spoken !== source ? { [spokenLang]: spoken } : undefined
    const translations = previous?.translations || spokenTranslation
      ? { ...previous?.translations, ...spokenTranslation }
      : undefined
    // Consecutive translation failures retain the source without speech, using the same
    // failed state and retry path as Listen.
    const translationFailure = draft.isFinal && !spokenTranslation ? draft.translationFailure : undefined
    const translationStates = translationFailure
      ? { ...previous?.translationStates, [spokenLang]: 'failed' as const }
      : previous?.translationStates
    const translationOutcomes = translationFailure
      ? { ...previous?.translationOutcomes, [spokenLang]: translationFailure }
      : previous?.translationOutcomes
    const seg: TranscriptSegment = {
      id: draft.id,
      speaker: 'me',
      lang: this.langs.myLang,
      text: source,
      translations,
      ...(translationStates ? { translationStates } : {}),
      ...(translationOutcomes ? { translationOutcomes } : {}),
      speechOutcome: draft.speechOutcome,
      isFinal: draft.isFinal,
      startMs: times.startMs,
      endMs: times.endMs
    }
    this.sendTranscript(seg)
    if (!draft.isFinal) return
    if (spoken) this.arbiter.rememberSpoken(spoken, now)
    this.recordFinalSegment(seg)
    this.scheduleLiveMinutes()
  }

  /** S12: transcriptは同期保存、MinutesGeneratorは非同期実行してstopをブロックしない。 */
  private saveAutomaticArtifacts(
    stamp: string,
    segments: TranscriptSegment[],
    sessionDir: string | null,
    finalization: MeetingFinalizationOutcome
  ): void {
    const userData = app.getPath('userData')
    const myLang = this.langs.myLang
    const minutesDetail = this.minutesDetail
    const brief: MeetingBrief = {
      ...this.store.brief,
      glossary: this.store.brief.glossary.map((entry) => ({ ...entry }))
    }
    try {
      const transcriptDir = join(userData, 'transcripts')
      mkdirSync(transcriptDir, { recursive: true })
      const md = `${renderTranscriptMarkdown(segments)}\n`
      writeFileSync(join(transcriptDir, `${stamp}.md`), md, 'utf8')
      // S35-1: 派生描画を会議フォルダにも置く(フォルダ単体で完結した閲覧・持ち出し単位)。
      // 旧transcripts/*.mdは既存の閲覧・エクスポート経路の互換のため併存させる
      if (sessionDir) writeFileSync(join(sessionDir, 'transcript.md'), md, 'utf8')
    } catch (err) {
      this.sendStatus({ message: `文字起こしの自動保存に失敗: ${(err as Error).message}` })
    }
    if (this.standaloneSpeech) {
      sendToWindow(this.win(), IPC.M2R.HISTORY_CHANGED, { stamp })
      return
    }
    // S73: 予定の時間帯はノートの開始(t0WallMs=S72-2 で再開を跨いで不変)〜この停止。非同期の生成中に
    // 次の会議が始まっても値が動かないよう、ここで固定する
    const noteWindow = {
      startWallMs: this.startedWallMs > 0 ? this.startedWallMs : Date.now(),
      endWallMs: Date.now()
    }
    void this.saveAutomaticMinutes(
      userData,
      stamp,
      segments,
      brief,
      myLang,
      minutesDetail,
      sessionDir,
      finalization,
      noteWindow,
      this.noteMeetingId
    )
  }

  private async saveAutomaticMinutes(
    userData: string,
    stamp: string,
    segments: TranscriptSegment[],
    brief: MeetingBrief,
    myLang: Lang,
    minutesDetail: MinutesDetail,
    sessionDir: string | null,
    finalization: MeetingFinalizationOutcome,
    noteWindow: { startWallMs: number; endWallMs: number },
    noteMeetingId: string | null
  ): Promise<void> {
    const cache = this.minutesCache // Capture before naming awaits or a new meeting starts.
    const canSave = captureHistoryArtifactOwner(stamp)
    if (!canSave()) return
    let minutes: string
    let structured: StructuredMinutes | null = null
    try {
      const llm = await getLlm('minutes')
      // Freeze this meeting's provider before title generation yields to the next meeting.
      if (!canSave()) return
      await this.saveAutoTitle(stamp, segments, brief, myLang, llm, canSave)
      if (!canSave()) return
      if (!llm) throw new Error('LLMが設定されていません')
      // S74-1: Markdown と構造化議事録は同じ 1 回の生成から取る(二度生成しない)
      const generated = await new MinutesGenerator(llm, { cache, minutesTranslator: this.minutesTranslator })
        .generateWithStructure(segments, brief, myLang, minutesDetail)
      minutes = generated.markdown
      structured = generated.structured
    } catch (err) {
      minutes = `> ⚠️ 生成失敗: ${(err as Error).message}`
    }

    if (finalization.kind !== 'complete') {
      const label = finalization.kind === 'failed' ? '失敗' : '未完了'
      minutes = `> ⚠️ 会議終了処理: ${label}。一部の文字起こしまたは翻訳が確定していない可能性があります。\n\n${minutes}`
    }

    if (!canSave()) return
    try {
      const minutesDir = join(userData, 'minutes')
      mkdirSync(minutesDir, { recursive: true })
      writeFileSync(join(minutesDir, `${stamp}.md`), `${minutes}\n`, 'utf8')
      if (sessionDir) writeFileSync(join(sessionDir, 'minutes.md'), `${minutes}\n`, 'utf8') // S35-1
      if (sessionDir) {
        await writeMinutes(sessionDir, {
          formatVersion: 2,
          structured,
          generatedAt: new Date().toISOString()
        })
        clearConfirmedAt(stamp)
      }
    } catch (err) {
      this.sendStatus({ message: `議事録の自動保存に失敗: ${(err as Error).message}` })
    }
    sendToWindow(this.win(), IPC.M2R.HISTORY_CHANGED, { stamp })
    void this.syncNoteToCalendar(stamp, minutes, sessionDir, noteWindow, noteMeetingId)
  }

  /**
   * S73: 停止のたびに確定した議事録を macOS カレンダーの「自動通訳くん」カレンダーへ予定として残す。
   * 設定 OFF(既定)なら何もしない。停止処理を待たせず、失敗は 1 行の通知に有界化する。
   */
  private async syncNoteToCalendar(
    stamp: string,
    minutes: string,
    sessionDir: string | null,
    noteWindow: { startWallMs: number; endWallMs: number },
    noteMeetingId: string | null
  ): Promise<void> {
    if (!noteMeetingId) return
    const settings = loadSettings({ deferOpenAiCredential: true })
    if (!settings.calendarSync) return
    const language = resolveUiLanguage(settings.uiLanguage, app.getLocale())
    try {
      await runForNote(stamp, async () => {
        if (noteIsDeleted(stamp)) return
        // The association (linkedEvent) survives regeneration; only confirmedAt is cleared.
        const targetCalendarId = await ensureAppCalendar(createCalendarHelperRunner(), settings)
        await syncMeetingNoteToCalendar(
        {
          stamp,
          meetingId: noteMeetingId,
          openerPort: config.noteOpener.port,
          historyTitle: historyDisplayTitle(stamp, language),
          confirmed: confirmedAtOf(stamp) !== null,
          startMs: noteWindow.startWallMs,
          endMs: noteWindow.endWallMs,
          minutes,
          minutesPath: sessionDir ? join(sessionDir, 'minutes.md') : null,
          language
        },
        { run: createCalendarHelperRunner(), calendarEventOf, setCalendarEvent, targetCalendarId }
        )
      })
    } catch (err) {
      this.sendStatus({
        message: uiText(language, 'カレンダーへの書き込みに失敗: {reason}', 'Could not write to Calendar: {reason}',
          { reason: (err as Error).message })
      })
    }
  }

  /** S31-4: 会議の内容から短い件名を作ってhistory-metaへ保存する(手動リネーム済みは触らない) */
  private async saveAutoTitle(
    stamp: string,
    segments: TranscriptSegment[],
    brief: MeetingBrief,
    myLang: Lang,
    llm: Llm | null,
    canSave: () => boolean
  ): Promise<void> {
    try {
      if (!llm) return
      const title = await generateMeetingTitle(llm, segments, brief, myLang)
      if (title && canSave() && setAutoTitle(stamp, title)) {
        sendToWindow(this.win(), IPC.M2R.HISTORY_CHANGED, { stamp })
      }
    } catch (err) {
      console.warn(`[history] 会議タイトルの自動生成に失敗: ${(err as Error).message}`)
    }
  }
}

/** 自分chの既存health retry。remote chはconfig.listen.stt.retryのtimerが所有する。 */
const HEALTH_CHECK_INTERVAL_MS = 2_000
const RESTART_BACKOFF_MIN_MS = 1_000
const RESTART_BACKOFF_MAX_MS = 30_000

interface RestartBackoff {
  nextAt: number
  delayMs: number
  failures: number
}

function newBackoff(): RestartBackoff {
  return { nextAt: 0, delayMs: RESTART_BACKOFF_MIN_MS, failures: 0 }
}

/** UI表示用のSTTエンジン名(モデル名・ラベルは config に集約) */
function sttEngineLabel(providerName: string): string {
  if (providerName === 'apple-speech') return config.appleStt.label
  if (providerName === 'openai-realtime-stt') return config.openaiStt.label
  return providerName
}

/** Provider-local ids are never exposed without a track/session namespace. */
export function scopedSegmentId(
  track: 'remote' | 'me' | 'my',
  generation: number,
  providerId: string
): string {
  const namespace = track === 'my' ? 'me' : track
  return `${namespace}:g${generation}:${providerId}`
}

/** Stabilization is intentionally cloud-only; local Whisper keeps its tested VAD path. */
export function usesClientTranscriptStabilization(providerName: string): boolean {
  // Commercial relay owns its normalized STT→translation pairing server-side;
  // client-side merging would detach pushed translations from segment ids.
  return providerName === 'openai-realtime-stt'
}
