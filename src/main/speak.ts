import { app, type BrowserWindow } from 'electron'
// CORE-3: 既定入力を変えられるのは audioRoute の調停器 1 本だけ(読み取りは非排他 API)
// S33-4b: 再生ヘルパー(audio-play)の取得も同マネージャ(createPcmPlayer)
import {
  audioDeviceStatus,
  createPcmPlayer,
  interpreterPathVerdict,
  ninjaMicWriterDiagnostics,
  virtualMicInUse
} from './helperProcesses'
import { audioRoute, audioRouteOperationWindowMs } from './audioRoute/runtime'
import type { RouteBoundary, RouteResult } from './audioRoute'
import { ConsecutiveInterpreter, type InterpreterRouteEntry } from './speak/consecutive'
import { startFailureGuard } from '@shared/translationGuard'
import { LiveInterpreter } from './speak/live'
import { SpeakPlayback } from './speak/playback'
import { profilePromptSection } from './pipeline/profile/inject'
import { loadProfile } from './pipeline/profile/store'
import { IPC } from '@shared/ipc'
import { sendToWindow } from './ipcSend'
import type { Lang, ListenOptions, RefusedTranslationGuard, SpeakState } from '@shared/types'
import { config } from './config'
import type {
  RealtimeTranslationFactory,
  RealtimeTranslationSession
} from './pipeline/translate/realtimeSpeech'
import { getLlm, getProcessingMode } from './pipeline/llm'
import { isCloudSttActive } from './cloudHealth'
import type { ContextStore } from './pipeline/context/ContextStore'
import { phaseTimeoutMs as machinePhaseTimeoutMs } from '@shared/speakMachine'
import { resolveLiveEngine, type LiveEngineKind } from './pipeline/simul'
import { FlowMonitor, type FlowIssue } from '@shared/flowMonitor'
import { PTT_DOUBLE_TAP_MS, PTT_HOLD_MS } from '@shared/ptt'
import { SILENT_INPUT_RMS } from '@shared/micRouting'
import { rmsInt16 } from '@shared/pcm'
import type { ListenMicFrames } from './audio/listenMicSignal'
import type { SpeakTranscriptDraft } from './speak/transcriptAgent'
import type { AiOutInterval } from '@shared/logArbiter'
import { resolveCaptureDeviceName } from '@shared/micResolve'
import { applyRoutePath, type RouteHealthState } from '@shared/routeHealth'
import type { InterpreterPathView } from '@shared/interpreterPath'
import { DeliveryTracker, type DeliveryEnd } from '@shared/speakDelivery'
import { AiAudioRecorder, type AiAudioTarget } from './speak/aiAudio'
import type { PlaybackTerminalFact, SpeechTerminalOutcome } from '@shared/speechOutcome'
import type { TranslationFailure } from '@shared/translationRetry'
import type { UtteranceScope } from './runtime/UtteranceScope'

export const SPEAK_PHASE_TIMEOUT_MS = config.speak.phaseTimeoutMs

/**
 * S4-7: 逐次通訳の開始準備(開始ゲート)の結果。guard は拒否理由で、発話アシスト等が理由と直し方を出すのに使う。
 * guard absent = 理由を特定できない拒否(処理モードの切替中・クラウド接続失敗等。案内文は main が別途出す)
 */
export type ConsecutiveReadiness =
  | { readonly ready: true }
  | { readonly ready: false; readonly guard?: RefusedTranslationGuard }

/** 経路の失敗理由を利用者の言葉へ。文言の正本はここ 1 箇所 */
export function routeFaultMessage(reason: string): string {
  switch (reason) {
    case 'audio_route_no_ninja_input': return '仮想マイクがありません(ドライバ未導入)'
    case 'audio_route_no_physical_input': return '戻せる実マイクが見つかりません'
    case 'audio_route_external_drift': return '既定入力が他のアプリ(Bluetooth通話・マイクテスト等)に奪われました'
    case 'audio_route_enter_exhausted': return '既定入力の切替が外部に取り消され続けています'
    case 'audio_route_journal_corrupt': return '復元情報が壊れています。手動で入力デバイスを確認してください'
    case 'audio_route_current_input_unsupported': return '現在の入力デバイスを判別できません'
    case 'audio_route_deadline_exceeded': return '既定入力の切替が時間内に確認できませんでした'
    case 'audio_route_wait_timeout': return '既定入力の切替を待てませんでした(処理は継続中)'
    case 'audio_route_lease_busy': return '別の通訳プロセスが仮想マイクを使用中のため、通訳を開始できません。'
    case 'audio_route_lease_lost': return '仮想マイクの保持が途切れたため、通訳を停止しました。'
    case 'audio_route_lease_unavailable': return '仮想マイクを使用できないため、通訳を開始できません。'
    case 'audio_route_driver_outdated': return '仮想マイクのドライバが古いため通訳を開始できません。更新してください。'
    default: return reason
  }
}

/**
 * R10: フェーズごとの最大滞留時間。本体は純ロジック層(@shared/speakMachine)にあり、
 * ここではconfigの表を部分適用して従来シグネチャのままre-exportする。
 */
export function phaseTimeoutMs(
  phase: SpeakState['phase'],
  ttsDurationMs?: number
): number | null {
  return machinePhaseTimeoutMs(
    phase,
    SPEAK_PHASE_TIMEOUT_MS,
    config.speak.speakingGraceMs,
    ttsDurationMs
  )
}

/**
 * Speak=通訳モード(docs/ARCHITECTURE.md §3)。
 * UX: Fnダブルタップ(または長押し)で通訳モード開始 → 話した内容は相手に届かず溜まる
 *     (既定入力→仮想マイクの一時切替で生声は相手に届かない, S6-8。相手の声は聞こえ続ける, S4-4)
 *     → もう一度ワンタップで確定 → 翻訳 → TTSが会議の仮想マイクへ発話。
 *     再生中のタップはbarge-in(即中断)。⌥Spaceはトグル操作のフォールバック。
 *
 * 構造(DESIGN-AUDIO-ENGINE-V4 §4): SpeakControllerはコーディネータとして
 * フェーズ状態機械・仮想マイク経路・Fnキー判定・流量監視・ウォッチドッグの横断関心事だけを持ち、
 * 逐次レーンは speak/consecutive.ts、liveレーンは speak/live.ts へ委譲する。
 */
export class SpeakController {
  private state: SpeakState = { phase: 'idle' }
  private readonly idleWaiters = new Set<() => void>()
  private liveLanguageDrainResolver: (() => void) | null = null
  private phaseWatchdog: ReturnType<typeof setTimeout> | null = null
  private phaseWatchdogDeadlineAt = 0
  private virtualMicHealthCheck: ReturnType<typeof setTimeout> | null = null
  /**
   * T81②: 経路ヘルスの直近の観測。**idleでも捨てない** —— 捨てると通訳区間の
   * たびに「初回の到達不能」として再通知され、抑制が効かなくなる
   */
  private routeHealth: RouteHealthState = 'unknown'
  /**
   * S6-14(v3): live の表示へ載せる「会議アプリが実際に読んでいる入力」の判定。idle で消す
   * (通知の抑制状態 `routeHealth` とは別。表示は区間ごと、抑制は区間をまたぐ)
   */
  private interpreterPath: InterpreterPathView | undefined
  /** idle へ戻るたびに進める。区間をまたいで届いた古い観測を捨てる */
  private interpreterPathGeneration = 0

  // Fnキー判定用
  private fnDownAt = 0
  private lastTapAt = 0
  private fnCombo = false
  private holdMode = false

  /** S8: Realtimeセッションは逐次レーンとliveレーンで共有の単一スロット */
  private rt: RealtimeTranslationSession | null = null
  private rtLastEventAt = 0
  /**
   * One owner for readiness, route admission and cancellation of every start.
   * lane=recording は逐次通訳の収録開始。その準備中だけ表示へ `preparing` を重ねる(S4-7)
   */
  private startRequest: { controller: AbortController; preparing: boolean; lane: 'recording' | 'other' } | null = null
  /** S4-7: 最後に rendererへ公開した `preparing`。変化したときだけ再公開する */
  private publishedPreparing = false
  // S14: 音声流量の自己監視(mic→gate→RT→ネイティブ再生)。再生側カウンタは
  // SpeakPlayback.counters()(受領chunksOut/排水playedFrames/underrun等)が持つ
  private flowMonitor = new FlowMonitor()
  private flowTimer: ReturnType<typeof setInterval> | null = null
  private flowMicFramesIn = 0
  private flowVoicedFramesIn = 0
  private flowGateFramesOut = 0
  /** S9-5: Realtimeから受信した翻訳音声の累計バイト数。 */
  public rtAudioBytes = 0
  /**
   * S30-7: 逐次通訳でrendererへ送出したTTS音声(WAV)の累計バイト数。
   * rtAudioBytesはrealtimeレーン専用の受信カウンタで、TTSレーンの送出は数えない。
   * 「AI音声を相手へ送ったか」の検証(V3)はこの2つの合計で判定する
   */
  public ttsAudioBytes = 0
  /** S19-2: ネイティブ再生へ実際に送出したAI音声の壁時計区間 */
  private aiOutput: AiOutInterval[] = []
  /** S31-5改(S33-4b): 直近にTTS音声を再生投入した時刻(再生完了が返るかの判定に使う) */
  private ttsSentAt = 0
  /** S31-5改(S33-4b): ネイティブ再生から最後に完了(排水)が返った時刻 */
  private playbackAckAt = 0
  /** S4-6: 逐次発話の送達追跡(再生決着後に発言ログを実送出内容へ補正する) */
  private readonly deliveryTracker = new DeliveryTracker()
  /**
   * S35-8: aiチャンネル(送出AI音声)の会議フォルダ録音。書き込み先はListenが所有する
   * 現在の会議フォルダで、index.tsがaiAudioTargetを注入する(未注入・録音無効ならnull=無録音)
   */
  aiAudioTarget: (() => AiAudioTarget | null) | null = null
  private readonly aiAudio = new AiAudioRecorder(
    () => this.aiAudioTarget?.() ?? null,
    config.recording.chunkMs,
    config.recording.maxDriftMs,
    // S52-15: 書込失敗によるAI録音の恒久停止(broken遷移)をユーザーへ1回通知する
    () => this.onMessage?.('AI音声の録音書き込みに失敗したため、この会議のAI録音を停止しました')
  )
  /** S35 Phase2: 逐次発話の実区間(壁時計)。beginRecordingで開始、確定/中断で終了 */
  private utterStartedWallMs: number | null = null
  private utterEndedWallMs: number | null = null
  private static readonly TRANSLATION_START_DEADLINE_MS = 15_000
  /**
   * S4-7: 開始ゲートを通った後、収録開始までの上限(経路の切替 5 秒 + 認識 helper の起動 10 秒 + 余裕)。
   * 超えたら準備中のまま待たせず、理由を特定できない開始失敗として閉じる
   */
  private static readonly RECORDING_START_DEADLINE_MS = 20_000
  /** Language V2: optional main-owned readiness gate for consecutive translation only. */
  beforeConsecutiveStart: (() => Promise<ConsecutiveReadiness>) | null = null
  /** Main-owned admission from the active meeting or a standalone local scope. */
  admitConsecutiveUtterance: ((id: string) => UtteranceScope | null) | null = null
  /** S60: live input activity for the main-owned meeting idle deadline. */
  onInputLevel?: (rms: number) => void

  /** 逐次通訳レーン(録音→翻訳→発話。realtime/localの2経路) */
  private readonly consecutive: ConsecutiveInterpreter
  /** S8-10: 同時通訳レーン(セッション生成・再接続・文脈再注入・ゲート) */
  private readonly live: LiveInterpreter

  constructor(
    private win: () => BrowserWindow | null,
    private getLangs: () => ListenOptions,
    private store: ContextStore,
    /** フェーズ変化の通知(録音中のListen一時停止などに使う) */
    private onPhase?: (phase: SpeakState['phase']) => void,
    /**
     * 発話の記録(発言ログ・議事録)。同一idの再呼び出しは同一セグメントの上書き
     * (S4-6: 再生決着後の送達補正が同じ経路で本文を差し替える)。
     * windowは発話の実区間(S35 Phase2)。送達補正の再呼び出しでは渡さない
     * (渡すと補正時刻でme行のendMsが伸びる)
     */
    private onSpoken?: (
      id: string,
      source: string,
      spoken: string,
      window?: { startWallMs: number; endWallMs: number },
      speechOutcome?: SpeechTerminalOutcome,
      translationFailure?: TranslationFailure
    ) => void,
    /** ステータスメッセージ表示(エラー通知) */
    private onMessage?: (message: string) => void,
    /** 通訳モード区間の実マイク名通知(S4-3。null=区間終了) */
    private onInterpreterMic?: (label: string | null) => void,
    /** S17-5: live S-Tが生成する投機partial/final segment。 */
    private onTranscript?: (draft: SpeakTranscriptDraft) => void,
    /**
     * 既定入力経路の調停器(注入口。省略時は main の唯一のインスタンス)。
     * 起動回復・quit も同じインスタンスを通る
     */
    route?: RouteBoundary,
    /** S33-4b: ネイティブ再生の注入口(テスト用)。省略時=audio-playヘルパーで生成 */
    playback?: SpeakPlayback,
    /** Commercial relay時だけ注入。Personal/BYOKはundefinedで既存直結を維持する。 */
    private readonly relay?: {
      configured(): boolean
      available(): boolean
      setMode(mode: 'listen' | 'consecutive' | 'simul'): Promise<boolean>
      realtimeFactory: RealtimeTranslationFactory
      sttProvider: import('./pipeline/stt/SttProvider').SttProvider
    }
  ) {
    this.route = route ?? audioRoute()
    this.playback =
      playback ??
      new SpeakPlayback({
        createPlayer: (session, options, handlers) =>
          createPcmPlayer(session, { ...options, ...handlers }),
        deviceStatus: audioDeviceStatus,
        virtualMicCandidates: config.virtualMic.candidates,
        // S15-2/S18-1: 再生位置はmain駆動の表示イベントとしてrendererへ流す
        onPosition: (position) => {
          // S4-6: 送達補正はハイライトと同じ位置情報を使う(基準系を分けない)
          this.deliveryTracker.notePosition(position.playedBytes)
          sendToWindow(this.win(), IPC.M2R.SPEAK_PLAYBACK_POSITION, position)
        },
        // R10: speaking→idleはmainがネイティブ再生の排水完了を直接検知して駆動する
        onStreamDrained: () => this.onPlaybackDone(),
        onTtsDone: () => this.onPlaybackDone(),
        writerDiagnostics: ninjaMicWriterDiagnostics,
        onTerminalFact: (fact) => this.onPlaybackTerminal(fact),
        onMessage: (message) => this.onMessage?.(message)
      })
    this.consecutive = new ConsecutiveInterpreter({
      win: () => this.win(),
      getLangs: () => this.getLangs(),
      store: this.store,
      phaseNow: () => this.phaseNow(),
      setState: (s) => this.setState(s),
      getRt: () => this.rt,
      setRt: (rt) => {
        this.rt = rt
      },
      rtAudioBytesNow: () => this.rtAudioBytes,
      addRtAudioBytes: (byteLength) => {
        this.rtAudioBytes += byteLength
      },
      noteRtEvent: () => {
        this.rtLastEventAt = Date.now()
      },
      lastRtEventAt: () => this.rtLastEventAt,
      sendRealtimeAudio: (buf) => this.sendRealtimeAudio(buf),
      sendTtsAudio: (buf, durationMs) => this.sendTtsAudio(buf, durationMs),
      buildContext: () => this.buildInterpreterContext(),
      prepareMode: () => this.relay?.setMode('consecutive') ?? Promise.resolve(false),
      relayAvailable: () => this.relay?.available() ?? false,
      realtimeFactory: this.relay?.realtimeFactory,
      targetLang: () => this.targetLang(),
      startToken: () => this.startRequest!.controller.signal,
      startSuperseded: (token) => !this.ownsStart(token) || this.phaseNow() !== 'idle',
      enterRoute: () => this.enterInterpreterRoute(this.startRequest!.controller.signal),
      exitRoute: () => { void this.requestRouteOff() },
      endStreamPlayback: (abort) => this.playback.endStream(abort),
      armVirtualMicHealthCheck: () => this.armVirtualMicHealthCheck(),
      armSpeakingWatchdog: (ttsDurationMs) => this.armPhaseWatchdog('speaking', ttsDurationMs),
      cancel: (result) => this.cancel(result),
      admitUtterance: (id) => this.admitConsecutiveUtterance?.(id) ?? null,
      onMessage: (message) => this.onMessage?.(message),
      onSpoken: (id, source, spoken, translationFailure) => translationFailure
        ? this.onSpoken?.(id, source, spoken, this.utteranceWindow(), {
            effectKey: id, kind: 'undelivered', lastFact: 'none',
            reason: translationFailure.reason === 'dependency-unavailable' ? 'provider-not-ready' : 'provider-rejected'
          }, translationFailure)
        : this.onSpoken?.(id, source, spoken, this.utteranceWindow()),
      openDelivery: (id) => this.deliveryTracker.open(id),
      beginDelivery: (id, source, spoken, markers) => {
        // S35-8: id確定=溜めた送出音声を発話1件=1ファイルとして確定する
        void this.aiAudio.commitUtterance(id)
        this.deliveryTracker.begin({ id, source, spoken, markers })
      }
    })
    // 経路の異常は購読 1 箇所で可視化する(通知を呼び出し箇所ごとに増やさない)
    this.unsubscribeRoute = this.route.subscribe((view) => {
      if (view.kind !== 'fault') {
        // 復旧した(idle/active)ら通知の抑制を解く。解かないと同じ理由の再発が二度と知らされない
        if (view.kind === 'idle' || view.kind === 'active') this.lastRouteFault = null
        return
      }
      // AP-114: 同時通訳は仮想マイクが安全境界そのもの。成立後に経路を失ったら(外部奪取の予算切れ・
      // リース喪失等)live を ON のまま残さない。残すと生声が相手へ届いているのに「AI訳を送出中」に見える
      if (this.phaseNow() === 'live') {
        this.lastRouteFault = view.reason
        this.handleLiveLost(
          view.reason,
          `⚠ 通訳の音声経路: ${routeFaultMessage(view.reason)}。同時通訳を停止しました`
        )
        return
      }
      if (view.reason === this.lastRouteFault) return
      this.lastRouteFault = view.reason
      this.onMessage?.(`⚠ 通訳の音声経路: ${routeFaultMessage(view.reason)}`)
    })
    this.live = new LiveInterpreter({
      onLiveLost: (reason, message) => this.handleLiveLost(reason, message),
      win: () => this.win(),
      phaseNow: () => this.phaseNow(),
      getRt: () => this.rt,
      setRt: (rt) => {
        this.rt = rt
      },
      buildContext: () => this.buildInterpreterContext(),
      realtimeFactory: this.relay?.realtimeFactory,
      sourceLang: () => this.getLangs().myLang,
      targetLang: () => this.targetLang(),
      addRtAudioBytes: (byteLength) => {
        this.rtAudioBytes += byteLength
      },
      noteRtEvent: () => {
        this.rtLastEventAt = Date.now()
      },
      noteInputChunk: () => {
        this.flowMicFramesIn += 1
        this.flowGateFramesOut += 1
      },
      onInputLevel: (rms) => this.onInputLevel?.(rms),
      sendRealtimeAudio: (buf) => this.sendRealtimeAudio(buf),
      endStreamPlayback: (abort) => this.playback.endStream(abort),
      setState: (s) => this.setState(s),
      onMessage: (message) => this.onMessage?.(message),
      onTranscript: (draft) => this.onTranscript?.(draft)
    })
  }

  // ---- ホットキーイベント ----

  /** ⌥Space等のトグル型ショートカット */
  onHotkeyTap(): void {
    if (this.state.phase === 'live') return
    if (this.state.phase === 'idle') this.beginRecording()
    else if (this.state.phase === 'recording') this.commitRecording()
    else this.cancel() // translating/speaking中はbarge-in
  }

  /**
   * S31-1: GUI(通訳ボタン)の押しっぱなし。ホットキーの長押しと同じ状態機械を使う。
   * `onFnHold`はfn-listener由来のcomboガードを見るが、ポインタ操作にcomboは無い
   */
  onPointerHoldStart(): void {
    if (this.state.phase !== 'idle') return
    this.holdMode = true
    this.beginRecording()
  }

  /** S31-1: GUIの押しっぱなしを離した。長押し録音中のときだけ確定送出する */
  onPointerHoldEnd(): void {
    if (this.holdMode && this.startRequest?.preparing) {
      this.cancel()
      return
    }
    if (this.state.phase === 'recording' && this.holdMode) this.commitRecording()
  }

  /** void文脈からの録音開始。失敗をunhandledRejectionにせずユーザーへ通知する(R10) */
  private beginRecording(): void {
    if (this.startRequest?.preparing) return
    // S4-7: 新しい押下は前回の結果を置き換える。新しい試みが別の操作で黙って打ち切られても、
    // 古い結果(前回の拒否理由など)を今回の結果として再表示しない
    if (this.state.phase === 'idle' && this.state.terminal) this.state = { phase: 'idle' }
    const token = this.beginStartRequest('recording')
    void this.startConsecutiveRecording(token)
  }

  private beginStartRequest(lane: 'recording' | 'other' = 'other'): AbortSignal {
    this.abortStartRequest()
    const controller = new AbortController()
    this.startRequest = { controller, preparing: true, lane }
    this.refreshPreparing()
    return controller.signal
  }

  private invalidateStartRequest(): void {
    this.abortStartRequest()
    this.refreshPreparing()
  }

  private abortStartRequest(): void {
    const request = this.startRequest
    this.startRequest = null
    request?.controller.abort()
  }

  private ownsStart(token: AbortSignal): boolean {
    return this.startRequest?.controller.signal === token && !token.aborted
  }

  private finishStartPreparation(token: AbortSignal): void {
    if (!this.ownsStart(token)) return
    this.startRequest!.preparing = false
    this.refreshPreparing()
  }

  /** S4-7: 逐次通訳の収録開始を準備中か(押下を受け付けたが、まだ収録していない) */
  private recordingPreparing(): boolean {
    return this.state.phase === 'idle' && this.startRequest?.lane === 'recording' && this.startRequest.preparing
  }

  private refreshPreparing(): void {
    if (this.recordingPreparing() !== this.publishedPreparing) this.publishState()
  }

  /**
   * S4-7: 押下時の拒否(terminal not_started)は、理由の前提(言語ペア・処理経路・資格)が変わると古くなる。
   * 結果の表示だけを消す。setState を通さない(idle 遷移の副作用=長押し状態の解除・経路の復元を起こさない)
   */
  dismissStartRefusal(): void {
    if (this.state.phase !== 'idle' || this.state.terminal?.kind !== 'not_started') return
    this.state = { phase: 'idle' }
    this.publishState()
  }

  /**
   * Both keyboard and typed speech have the same bounded, cancellable readiness.
   * S4-7: 拒否は何も録っていない結果(`not_started`)で、開始ゲートの理由を添える。「もう一度お話しください」にしない
   */
  private async prepareConsecutiveStart(token: AbortSignal): Promise<boolean> {
    if (!this.beforeConsecutiveStart) return this.ownsStart(token)
    let timeout: ReturnType<typeof setTimeout> | null = null
    let onAbort: (() => void) | undefined
    const notReady: ConsecutiveReadiness = { ready: false }
    try {
      const gate = this.beforeConsecutiveStart()
      /** 取消・期限切れがゲートの答えより先に結果を決めた(ゲートの答えは後から届く) */
      let interrupted = false
      const readiness = await Promise.race([
        gate,
        new Promise<ConsecutiveReadiness>((resolve) => {
          onAbort = () => { interrupted = true; resolve(notReady) }
          token.addEventListener('abort', onAbort, { once: true })
          if (token.aborted) { interrupted = true; resolve(notReady) }
        }),
        new Promise<ConsecutiveReadiness>((resolve) => {
          timeout = setTimeout(() => {
            if (this.ownsStart(token)) {
              this.onMessage?.('通訳の開始準備がタイムアウトしました。接続・残高・音声経路を確認して再試行してください')
            }
            interrupted = true
            resolve(notReady)
          }, SpeakController.TRANSLATION_START_DEADLINE_MS)
        })
      ])
      if (!readiness.ready && this.ownsStart(token) && this.phaseNow() === 'idle') {
        this.setState({ phase: 'idle', terminal: readiness.guard ? { kind: 'not_started', guard: readiness.guard } : { kind: 'not_started' } })
      }
      if (!interrupted) return readiness.ready && this.ownsStart(token)
      // S4-7: 準備中に取り消された(長押しを離した・取消・期限切れ)開始でも、ゲートが後から理由つきで断ったら
      // その理由を出す。取り消しを「理由なし」で終わらせると、診断の遅い拒否(NinjaMic 等)が永遠に見えない。
      // 新しい開始が始まっていれば出さない(その結果を上書きしない)
      const late = await gate.catch((): ConsecutiveReadiness => notReady)
      const terminal = this.state.phase === 'idle' ? this.state.terminal : undefined
      const replaceable = terminal?.kind === 'cancelled' || (terminal?.kind === 'not_started' && !terminal.guard)
      if (!late.ready && late.guard && replaceable && (this.startRequest === null || this.ownsStart(token))) {
        this.setState({ phase: 'idle', terminal: { kind: 'not_started', guard: late.guard } })
      }
      return false
    } catch (error) {
      if (this.ownsStart(token)) {
        this.onMessage?.(`通訳の開始準備に失敗: ${(error as Error).message}`)
        if (this.phaseNow() === 'idle') this.setState({ phase: 'idle', terminal: { kind: 'not_started' } })
      }
      return false
    } finally {
      if (timeout) clearTimeout(timeout)
      if (onAbort) token.removeEventListener('abort', onAbort)
    }
  }

  private async startConsecutiveRecording(token: AbortSignal): Promise<void> {
    let stalled: ReturnType<typeof setTimeout> | null = null
    try {
      if (!(await this.prepareConsecutiveStart(token)) || !this.ownsStart(token) || this.phaseNow() !== 'idle') return
      this.utterStartedWallMs = Date.now()
      this.utterEndedWallMs = null
      stalled = setTimeout(() => {
        if (!this.ownsStart(token) || !this.recordingPreparing()) return
        this.onMessage?.('逐次通訳の開始が時間内に終わりませんでした。もう一度お試しください')
        this.cancel('not_started')
      }, SpeakController.RECORDING_START_DEADLINE_MS)
      await this.consecutive.startRecording()
    } catch (error) {
      if (this.ownsStart(token)) {
        this.onMessage?.(`通訳モードの開始に失敗: ${(error as Error).message}`)
        this.setState({ phase: 'idle', terminal: { kind: 'not_started' } })
      }
    } finally {
      if (stalled) clearTimeout(stalled)
      this.finishStartPreparation(token)
    }
  }

  /** void文脈からの確定処理。失敗時は通知して状態機械をidleへ戻す(R10) */
  private commitRecording(): void {
    const token = this.startRequest?.controller.signal
    // S35 Phase2: 発話区間の終点=確定タップ(訳出・再生の遅延をendMsへ含めない)
    if (this.utterEndedWallMs === null) this.utterEndedWallMs = Date.now()
    this.consecutive.stopAndTranslate().catch((err: unknown) => {
      if (!token || !this.ownsStart(token)) return
      this.onMessage?.(`通訳の確定処理に失敗: ${(err as Error).message}`)
      this.cancel('failed')
    })
  }

  /** S35 Phase2: 逐次発話の実区間(壁時計)。確定前の中断はnow終端 */
  private utteranceWindow(): { startWallMs: number; endWallMs: number } | undefined {
    if (this.utterStartedWallMs === null) return undefined
    return {
      startWallMs: this.utterStartedWallMs,
      endWallMs: this.utterEndedWallMs ?? Date.now()
    }
  }

  onFnDown(): void {
    this.fnDownAt = Date.now()
    this.fnCombo = false
  }

  /** Fn+矢印キー等のコンボはPTT操作として扱わない */
  onFnCombo(): void {
    this.fnCombo = true
  }

  onFnUp(): void {
    if (this.state.phase === 'live') return
    if (this.fnCombo) return
    if (this.holdMode && this.startRequest?.preparing) {
      this.cancel()
      return
    }
    const heldMs = Date.now() - this.fnDownAt
    const now = Date.now()

    if (this.state.phase === 'recording') {
      if (this.holdMode) {
        // 長押し録音: 離した時点で確定
        this.commitRecording()
      } else if (heldMs < PTT_HOLD_MS) {
        // トグル録音中のワンタップ: 停止→翻訳→再生
        this.commitRecording()
      }
      return
    }
    if (this.state.phase === 'translating' || this.state.phase === 'speaking') {
      this.cancel() // barge-in
      return
    }
    // idle
    if (heldMs >= PTT_HOLD_MS) {
      // 長押し開始検出が理想だが、まずは「押している間」をholdMode扱いで開始
      // (downイベント時に開始するとタップと区別できないため、次回downで開始する)
      return
    }
    const isDoubleTap = now - this.lastTapAt < PTT_DOUBLE_TAP_MS
    this.lastTapAt = now
    if (isDoubleTap) {
      this.holdMode = false
      this.beginRecording()
    }
  }

  /** Fn押下が350ms継続したら長押し録音を開始する(fnListenerのHOLDイベントから) */
  onFnHold(): void {
    if (this.state.phase === 'live') return
    if (this.fnCombo || this.state.phase !== 'idle') return
    this.holdMode = true
    this.beginRecording()
  }

  // ---- 仮想マイク経路(S6-8) ----

  /** S6-8(v4): 仮想マイクルートはトランザクションマネージャ経由(exit→enterは合流、レース根治) */
  private readonly route: RouteBoundary
  /** 保留中の OFF 要求(合流用)。新しい ON で無効になる */
  private pendingRouteOff: Promise<RouteResult> | null = null
  /** 経路購読の解除。quit 時に main が呼ぶ */
  readonly unsubscribeRoute: () => void
  private lastRouteFault: string | null = null
  private routeSequence = 0

  /** S33-4b: AI音声のネイティブ再生とsink解決の所有者(音声PCMはIPC境界を渡らない) */
  private readonly playback: SpeakPlayback

  /** アプリ終了時: 保持中でも必ず既定入力を復元する(index.tsのwill-quitから) */
  releaseAudioRoute(): Promise<void> {
    return this.requestRouteOff().then(() => undefined)
  }

  /**
   * S6-8: 通訳モード区間の既定入力切替(→仮想マイク)。会議アプリへは無音になり生声が漏れない。
   * `ready` は「最新観測にもとづいて開始を許可した」であって、相手の受信保証ではない。
   */
  private async enterInterpreterRoute(token: AbortSignal): Promise<InterpreterRouteEntry> {
    const requestId = `speak-on-${++this.routeSequence}`
    const deadline = Date.now() + audioRouteOperationWindowMs
    this.pendingRouteOff = null // 新しい ON は保留中の OFF を追い越す。以後の OFF は新しい要求になる
    this.route.request({ kind: 'on', requestId, sessionId: requestId, deadline })
    const result = await this.route.settled(requestId, deadline)
    if (!this.ownsStart(token)) {
      // 失効させた側(cancel / stop / 新しい開始)が経路を要求済み。ここで OFF を出すと、
      // 追い越した新しい開始の ON を取り消してしまう(S-A5, S8-13)
      return { ready: false, guard: null }
    }
    if (result.kind === 'ready') {
      this.onInterpreterMic?.(result.captureName)
      return { ready: true }
    }
    this.onInterpreterMic?.(null)
    if (result.kind === 'failed') {
      this.onMessage?.(`通訳モード: ${routeFaultMessage(result.reason)}(AI音声は相手に届きません)`)
      this.onRouteFailure?.(result.reason)
      return { ready: false, guard: startFailureGuard(result.reason) }
    }
    return { ready: false, guard: null }
  }

  private onRouteFailure: ((reason: string) => void) | null = null
  private onLiveLost: ((reason: string) => void) | null = null
  /**
   * D-9/S7-18: 取り込み側(MicSessionController)が持つ除外デバイスと通訳用の実マイク名。同時通訳の直接取り込みも
   * 同じ入力でマイクを解決する(除外済みのデジタル無音マイクを選んで取り込みが失敗し続けない)
   */
  private captureHints: () => { deadNames: readonly string[]; realMicLabel: string | null } =
    () => ({ deadNames: [], realMicLabel: null })

  setCaptureHints(hints: () => { deadNames: readonly string[]; realMicLabel: string | null }): void {
    this.captureHints = hints
  }
  /**
   * AP-114 / S-A3: 同時通訳の成立後に続けられなくなったとき(経路喪失・マイク取り込みの枯渇・再接続の枯渇)の停止を、
   * 意図・スイッチ表示の所有者へ渡す購読口
   */
  setLiveLostListener(listener: ((reason: string) => void) | null): void {
    this.onLiveLost = listener
  }

  /** live を ON のまま残さない共通の停止入口。未配線(単体試験)ならここで止める */
  private handleLiveLost(reason: string, message: string): void {
    if (this.phaseNow() !== 'live') return
    this.onMessage?.(message)
    if (this.onLiveLost) this.onLiveLost(reason)
    else this.stopLive({ quiet: true }).catch((error: unknown) => {
      this.onMessage?.(`同時通訳の停止に失敗: ${(error as Error).message}`)
    })
  }
  /** AP-103 follow-up: 経路の開始失敗を、同時通訳スイッチの注釈に残すための購読口 */
  setRouteFailureListener(listener: ((reason: string) => void) | null): void {
    this.onRouteFailure = listener
  }

  /**
   * 復元の入口は**これ 1 本だけ**。cancel・watchdog・barge-in・明示 OFF・会議終了・quit が
   * 同じ要求を出し、同じ結果型を受け取る(await するかどうかで実装を分けない)。
   */
  private requestRouteOff(): Promise<RouteResult> {
    this.onInterpreterMic?.(null)
    // S-A2: 保留中の OFF があれば合流する。重ねて要求すると後の OFF が先の OFF の待機を superseded で終わらせ、
    // 復元に成功していても停止境界が失敗として扱う
    if (this.pendingRouteOff) return this.pendingRouteOff
    const requestId = `speak-off-${++this.routeSequence}`
    const deadline = Date.now() + audioRouteOperationWindowMs
    this.route.request({ kind: 'off', requestId, deadline })
    const settled = this.route.settled(requestId, deadline)
    this.pendingRouteOff = settled
    void settled.finally(() => { if (this.pendingRouteOff === settled) this.pendingRouteOff = null })
    return settled
  }

  /** 停止境界用: 既定入力の復元を確認できなければ reject する(R25-4: Local・会議終了を偽装しない) */
  private async restoreRouteOrThrow(): Promise<void> {
    const result = await this.requestRouteOff()
    if (result.kind === 'failed') throw new Error(routeFaultMessage(result.reason))
  }

  /** Recording OFF barrier for both AI sequential and AI live channels. */
  async disableRecordingPersistence(): Promise<void> {
    this.aiAudio.discardUtterance()
    await this.aiAudio.closeLive()
  }

  /** Meeting reset/logout/quit の単一停止barrier。admissionはcancelで同期的に閉じる。 */
  async stopForMeetingEnd(maximumMs = 5_000): Promise<void> {
    this.cancel()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        // 会議終了・新しいノートは既定入力の復元失敗で止めない。復元責務は Route の journal が保持して再試行し、
        // 失敗は経路の購読(route.subscribe の fault)が利用者へ通知する。Local 化(Boost OFF)だけが失敗を返す
        Promise.all([this.disableRecordingPersistence(), this.requestRouteOff()]).then(() => undefined),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('speak-stop-timeout')), maximumMs)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  // ---- マイク入力のディスパッチ ----

  /** S17-3/S33-4a: マイク音声(mainのネイティブ取込セッション由来)は逐次通訳のみ。
   *  liveはVoiceAgentが実マイクを直接取得する。未使用形式はgetterを読まず変換もしない。 */
  pushAudio(frames: Pick<ListenMicFrames, 'speakInput16' | 'realtimeInput24'>): void {
    if (this.state.phase !== 'recording') return
    const frame16 = frames.speakInput16
    this.flowMicFramesIn += 1
    // S14-2(v2): 有声フレーム数(gate-blocked誤検知の防止。無音保留は堰き止めではない)
    if (rmsInt16(new Int16Array(frame16)) > SILENT_INPUT_RMS) this.flowVoicedFramesIn += 1
    if (this.rt) {
      this.rt.sendAudio24(frames.realtimeInput24)
      this.flowGateFramesOut += 1
    } else {
      this.consecutive.sendSttAudio(frame16)
      this.flowGateFramesOut += 1
    }
  }

  // ---- 同時通訳(live)の開始/停止 ----

  /** S8-10/S16: Listen連動の同時通訳セッションを開始する(engineOverrideはE2E/デバッグ用)。 */
  async startLive(engineOverride?: LiveEngineKind): Promise<boolean> {
    if (this.phaseNow() === 'live') return true
    // S30-6: ローカルモードでは同時通訳を提供しない(オンデバイスLLMでは同時通訳の
    // パフォーマンスが出ないためのユーザー仕様決定 2026-08-11)。逐次通訳は利用可
    if (getProcessingMode() === 'local') {
      this.onMessage?.(
        '同時通訳はクラウド(ハイパフォーマンス)モード専用です(⚙設定で切替)。ローカルでは逐次通訳(通訳キー)をご利用ください'
      )
      return false
    }
    // Admit before any await so cancellation also covers preparation while still idle.
    let token = this.beginStartRequest()
    try {
      // S32-4: クラウド非活性(オフライン/キー無し)でも開始しない(既存どおり同時通訳は
      // クラウド専用=S30-6の判定をクラウド活性まで拡張。実効モードの反映はidle境界=S20-1
      // なので、切替前の隙間をここで塞ぐ)。engineOverride(デバッグAPI/E2E=S16-4)は
      // 逃がし弁として素通しする(S16-7のキー無しsimul検証等)
      const relayReady = this.relay?.configured() ? await this.relay.setMode('simul') : false
      if (!this.ownsStart(token) || this.phaseNow() === 'live') return false
      if (!engineOverride && !relayReady && !isCloudSttActive()) {
        this.onMessage?.(
          '⚠ クラウドなし(オフラインまたはAPIキー未設定)のため同時通訳を開始できません。接続とAPIキーをご確認ください'
        )
        return false
      }
      // S8-10(v3): 会話中の任意タイミングでONできる。逐次通訳の実行中は中断(barge-in)して切り替える
      const interruptedConsecutive = this.phaseNow() !== 'idle'
      if (interruptedConsecutive) this.cancel()
      if (interruptedConsecutive) token = this.beginStartRequest()
      // cancelの復元はdesired-state queueで非同期。実マイク名解決の前に完了を待つ。
      if (interruptedConsecutive) {
        await this.requestRouteOff()
        if (!this.ownsStart(token) || this.phaseNow() !== 'idle') return false
      }
      const llm = relayReady ? null : await getLlm('live')
      if (!this.ownsStart(token) || this.phaseNow() !== 'idle') return false
      // S16: エンジン解決。realtime=検証済みOpenAIキー必須(従来仕様)/simul=LLMがあれば動く
      const engine =
        engineOverride ??
        (relayReady ? 'realtime' :
        resolveLiveEngine(config.speak.liveEngine, {
          hasOpenAiKey: !!llm && !llm.local,
          hasLlm: !!llm,
          localMode: getProcessingMode() === 'local'
        }))
      if (engine === 'realtime' && !relayReady && (!llm || llm.local)) {
        this.onMessage?.('同時通訳には検証済みのOpenAIキーが必要です(⚙設定)')
        return false
      }
      if (engine === 'simul' && !llm) {
        this.onMessage?.('同時通訳にはLLMが必要です(⚙でOpenAIキーを設定するかApple Intelligenceを有効化)')
        return false
      }

      // S17-2: 仮想マイクへ既定入力を切り替える前に、直接取込する実マイク名を固定する。
      // 既定入力が仮想マイクに残留している場合(前回セッションのクラッシュ等)は、
      // S7-14と同じ思想で実在する実マイクへフォールバックする(固着でliveを不能にしない)
      const e2eFeedDevice =
        process.env.JIDO_E2E === '1' ? process.env.JIDO_E2E_FEED_DEVICE?.trim() : undefined
      let deviceName = e2eFeedDevice ?? ''
      if (!deviceName) {
        try {
          const status = await audioDeviceStatus()
          const hints = this.captureHints()
          const resolved = resolveCaptureDeviceName(
            status.devices,
            status.defaultInput,
            config.virtualMic.candidates,
            { deadNames: [...hints.deadNames], realMicLabel: hints.realMicLabel }
          )
          if (!resolved) {
            this.onMessage?.('同時通訳の実マイクを解決できません(実マイクが見つかりません)')
            return false
          }
          deviceName = resolved
        } catch (err) {
          this.onMessage?.(`同時通訳の実マイク解決に失敗: ${(err as Error).message}`)
          return false
        }
      }
      if (!this.ownsStart(token) || this.phaseNow() !== 'idle') return false

      const interpreterRouteReady = (await this.enterInterpreterRoute(token)).ready
      if (!this.ownsStart(token) || this.phaseNow() !== 'idle') return false
      // 同時通訳では仮想マイクが安全境界そのもの。経路を確認できない状態で
      // liveを公開すると、生声を相手へ漏らしながら「AI訳を送出中」と表示してしまう。
      // relayの料金laneも安価なListenへ戻し、明示的な再試行を待つ。
      if (!interpreterRouteReady) {
        this.onMessage?.('同時通訳の音声出力を準備できませんでした。音声セットアップを確認してください。')
        return false
      }
      this.live.prepare(deviceName, engine, llm, getProcessingMode())
      this.consecutive.clearPending()
      this.consecutive.resetRealtimeText()
      try {
        this.live.createSession()
        this.setState({ phase: 'live', text: '' })
        this.live.startContextRefresh()
        // 開始が無通知だと「押しても何も起きない」ように見える(実地フィードバック)ため明示する
        this.onMessage?.('🌐 同時通訳ON: AI訳を相手へ送出します')
        this.armVirtualMicHealthCheck()
        return true
      } catch (err) {
        this.onMessage?.(`同時通訳の開始に失敗: ${(err as Error).message}`)
        this.rt = null
        this.live.closeSession()
        void this.requestRouteOff()
        this.setState({ phase: 'idle' })
        return false
      }
    } finally {
      this.finishStartPreparation(token)
    }
  }

  /**
   * S8-10(v2): 明示OFFは送信・残音・仮想マイク経路の停止barrier。
   * UIが「生声に戻った」と表示してから最大5秒間も仮想マイクが残ると、
   * ユーザーの明示操作と実際の音声経路が逆になる。そのため成功の状態公開は
   * ネイティブ経路復元と録音writer closeの後だけにする。
   */
  async stopLive(opts: { quiet?: boolean } = {}): Promise<void> {
    const token = this.beginStartRequest()
    try {
      if (this.phaseNow() !== 'live') {
        // public phaseがidleでも、開始処理が経路確立待ちまで進んでいる場合がある。
        // OFFはその遅延継続を失効させたうえで、実マイク復元も確認する。
        if (this.phaseNow() === 'idle') await this.releaseAudioRoute()
        return
      }
      this.live.clearReconnect()
      this.live.resetFailures()
      this.rt = null
      this.live.closeSession()
      // ユーザーのOFFは「今すぐ生声」の命令。残音をドレインすると
      // OFF後もAI音声が相手へ送出されるため、ここは明示的にabortする。
      this.playback.endStream(true)
      const terminal = await Promise.allSettled([
        this.aiAudio.closeLive(),
        this.requestRouteOff().then((result) => {
          if (result.kind !== 'restored') throw new Error(routeFaultMessage(result.kind === 'failed' ? result.reason : result.kind))
        })
      ])
      // live session/cloud audioはrouteの成否と独立にterminalへ進める。
      // routeが不明でもswitchをONのまま残す方が危険なので、非liveを公開し、
      // 「生声へ復帰」の成功文言だけを抑止して呼出し元へ部分失敗を返す。
      if (this.ownsStart(token)) this.setState({ phase: 'idle' })
      const failed = terminal.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed) throw failed.reason
      if (this.ownsStart(token) && !opts.quiet) this.onMessage?.('同時通訳OFF: 生声のみに戻しました')
    } finally {
      this.finishStartPreparation(token)
    }
  }

  /**
   * Local is a synchronous privacy/spend revocation boundary. This method is
   * deliberately unconditional: `phase === idle` can still mean startLive is
   * awaiting relay/device setup. `cancel` invalidates that continuation and
   * requestRouteOff proves the real-input route before Local may be acknowledged.
   */
  async stopForLocalMode(): Promise<void> {
    // Local/OFF is not a preference for the next utterance. It revokes the
    // current recording/translation/TTS/live scope immediately. All terminal
    // receipts are awaited before main may publish visible Local.
    const terminal = await Promise.allSettled([
      this.cancelNow(false),
      this.disableRecordingPersistence(),
      this.restoreRouteOrThrow()
    ])
    const failed = terminal.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed) throw failed.reason
  }

  /** S16: 現在のliveエンジン(E2E /state・診断用) */
  liveEngineNow(): LiveEngineKind {
    return this.live.engineNow()
  }

  /** R12/R13: 通訳セッションへ渡す圧縮文脈(過去会議プロファイル+当会議のローリング文脈) */
  private buildInterpreterContext(): string {
    let profile = ''
    try {
      // S2-11: 用語集はターゲット言語と両立する訳語のみ注入(zh汚染がja/en通訳を汚さない)
      profile = profilePromptSection(
        loadProfile(app.getPath('userData')),
        config.profile.promptMaxTokens,
        this.targetLang()
      )
    } catch {
      // プロファイル無し/破損は文脈なしで続行
    }
    const live = this.store.compressedContext(config.speak.realtime.contextMaxTokens)
    return [profile, live].filter(Boolean).join('\n\n')
  }

  /** Speakバーからの直接発話 */
  async commitText(text: string): Promise<void> {
    if (this.phaseNow() === 'recording' || this.phaseNow() === 'live') return
    let token = this.beginStartRequest()
    try {
      if (!(await this.prepareConsecutiveStart(token)) || !this.ownsStart(token)) return
      // Keep current playback while readiness is checked. Admission replaces it
      // synchronously, so a late permission can never cancel a newer utterance.
      this.cancel()
      token = this.beginStartRequest()
      await this.consecutive.commitText(text)
    } catch (error) {
      if (this.ownsStart(token)) {
        this.onMessage?.(`通訳モードの開始に失敗: ${(error as Error).message}`)
        this.setState({ phase: 'idle', terminal: { kind: 'failed' } })
      }
    } finally {
      this.finishStartPreparation(token)
    }
  }

  /**
   * ネイティブ再生の完了通知(S33-4b: mainが排水完了を直接検知する。
   * 旧rendererのSPEAK_PLAYBACK_DONE/workletドレイン通知の後継=R10のspeaking→idle駆動源)
   */
  onPlaybackDone(): void {
    // S31-5改: ネイティブ再生が実際に完了したことの証拠
    this.playbackAckAt = Date.now()
    // S4-6: 排水完了=全文送達。補正は出ない(全文一致)が、ここで追跡を解除しないと
    // 後続のcancel等が完了済み発話を「中断」として誤補正する
    const outcome = this.settleDelivery('drained')
    if (this.state.phase === 'speaking') this.setState({
      phase: 'idle', ...(outcome ? { terminal: { kind: 'playback' as const, outcome } } : {})
    })
    this.consecutive.finishPlayback()
    if (this.liveLanguageDrainResolver) {
      const resolve = this.liveLanguageDrainResolver
      this.liveLanguageDrainResolver = null
      this.setState({ phase: 'idle' })
      resolve()
    }
  }

  /** S4-6: 再生決着→必要なら発言ログを実送出内容へ補正(同一IDの上書き) */
  onPlaybackTerminal(fact: PlaybackTerminalFact): void {
    this.deliveryTracker.noteTerminal(fact)
  }

  private settleDelivery(end: DeliveryEnd): SpeechTerminalOutcome | null {
    this.deliveryTracker.settle(end)
    const publication = this.deliveryTracker.takeTerminalPublication()
    if (publication) {
      this.onSpoken?.(publication.id, publication.source, publication.spoken, undefined, publication.outcome)
    }
    return publication?.outcome ?? null
  }

  private cancelNow(
    closeLiveRecording = true,
    end: DeliveryEnd = 'aborted',
    result: 'cancelled' | 'failed' | 'not_started' = end === 'stalled' ? 'failed' : 'cancelled'
  ): Promise<void> {
    const active = this.state.phase !== 'idle' || this.startRequest?.preparing === true
    // 公開は末尾の setState が 1 回で行う(ここで preparing の解除だけを先に出すと古い結果が一瞬見える)
    this.abortStartRequest()
    this.live.clearReconnect()
    this.consecutive.invalidateCurrentUtterance()
    // S35 Phase2: 録音中の中断は中断時刻を発話区間の終端にする(flushの記録より先に確定)
    if (this.utterStartedWallMs !== null && this.utterEndedWallMs === null) {
      this.utterEndedWallMs = Date.now()
    }
    // S4-6: barge-inで破棄される途中発話(finishRealtime未到達)を、リセット前にログへ残す
    this.consecutive.flushInterruptedUtterance()
    this.consecutive.cancelTts()
    this.consecutive.clearPending()
    const wasLive = this.phaseNow() === 'live'
    if (wasLive) {
      this.rt = null
      this.live.closeSession()
    } else {
      const rt = this.rt
      if (rt) {
        this.rt = null
        rt.close()
      }
    }
    // barge-in: TTS・ストリームとも即時停止(旧: DONE{abort:true}+renderer stopTts)
    this.playback.abortAll()
    // S4-6: 中断として決着(abort前に観測済みの再生位置で実送出分を確定する)
    this.settleDelivery(end)
    const sttClose = this.consecutive.closeStt()
    this.consecutive.releaseFinalWaiter()
    // Preparation can own a pending route even before a public non-idle phase.
    if (this.phaseNow() === 'idle') void this.requestRouteOff()
    this.setState(active ? { phase: 'idle', terminal: { kind: result } } : this.state)
    return wasLive && closeLiveRecording
      ? Promise.all([sttClose, this.aiAudio.closeLive()]).then(() => undefined)
      : sttClose
  }

  /** result=not_started は S4-7: 収録を始める前に打ち切った(準備の期限切れ) */
  cancel(result: 'cancelled' | 'failed' | 'not_started' = 'cancelled'): void {
    void this.cancelNow(true, 'aborted', result).catch((error: unknown) => {
      this.onMessage?.(`通訳の停止処理に失敗: ${(error as Error).message}`)
    })
  }

  // ---- helpers ----

  /** メソッド跨ぎのTS narrowingを避けて現在フェーズを読む */
  phaseNow(): SpeakState['phase'] {
    return this.state.phase
  }

  /** T124/R19: renderer再読込時のpull同期へ現在の完全な表示状態を返す。 */
  getState(): SpeakState {
    return { ...this.publicState() }
  }

  /**
   * S6-14(v3): 送出する表示状態。live にだけ経路の判定を添える(内部の状態機械は path を持たない)。
   * S4-7: 逐次通訳の開始準備中は idle に `preparing` を重ねる(内部の状態機械は preparing を持たない)
   */
  private publicState(): SpeakState {
    if (this.state.phase === 'live' && this.interpreterPath) return { ...this.state, path: this.interpreterPath }
    if (this.state.phase === 'idle' && this.recordingPreparing()) return { ...this.state, preparing: true }
    return this.state
  }

  private publishState(): void {
    this.publishedPreparing = this.recordingPreparing()
    sendToWindow(this.win(), IPC.M2R.SPEAK_STATE, this.publicState())
  }

  /** S11-7: 進行中の逐次発話は旧selectionのままidleまで完走させる。 */
  waitUntilIdle(): Promise<void> {
    if (this.state.phase === 'idle') return Promise.resolve()
    return new Promise<void>((resolve) => this.idleWaiters.add(resolve))
  }

  /** S11-7 live swap: 旧sessionの新規入力/未送出responseだけを先に停める。 */
  stopLiveInputForLanguageSwap(): void {
    if (this.state.phase !== 'live') return
    this.invalidateStartRequest()
    this.live.clearReconnect()
    this.live.resetFailures()
    this.rt = null
    this.live.closeSession()
    void this.aiAudio.closeLive()
  }

  cancelUnsentLiveForLanguageSwap(): void {
    // closeSessionはproviderの未送出responseも破棄する。確定済みPCMはplayback側に残す。
    this.live.closeSession()
  }

  /** 確定済みphraseの再生排水まで待ち、その後だけidleへ移る。 */
  drainCommittedLiveForLanguageSwap(): Promise<void> {
    if (this.state.phase !== 'live') return Promise.resolve()
    if (this.liveLanguageDrainResolver) return this.waitUntilIdle()
    return new Promise<void>((resolve) => {
      this.liveLanguageDrainResolver = resolve
      this.playback.endStream(false)
    })
  }

  /** V5専用: ウォッチドッグ検証のため状態機を意図的に詰ませる */
  debugForcePhase(phase: 'speaking' | 'recording' | 'live' | 'idle'): void {
    if (phase === 'speaking') this.setState({ phase, text: 'E2E forced phase' })
    else if (phase === 'recording') this.setState({ phase, partial: '' })
    else if (phase === 'live') this.setState({ phase, text: '' })
    else this.setState({ phase })
  }

  private targetLang(): Lang {
    const meeting = this.getLangs().meetingLang
    return meeting === 'auto' ? 'en' : meeting
  }

  /** S11-3: Listen中の言語変更を稼働中の通訳セッション(realtime/simul)の出力言語へ即時反映する */
  onLangsChanged(): void {
    this.rt?.setTargetLang(this.targetLang())
    this.live.setTargetLang(this.targetLang()) // S16: simulセッションへも追従
  }


  /** E2E操作モードの内部テキスト観測。JIDO_DEBUG /stateには公開しない。 */
  debugTexts(): { source: string; spoken: string } {
    // live中はliveレーンの入力書き起こし/送出訳(v3で追加)、それ以外は逐次レーンの値
    return this.phaseNow() === 'live' ? this.live.textsNow() : this.consecutive.textsNow()
  }

  /** S33-4b: realtime/live翻訳音声(24k PCM16)をネイティブ再生へ投入する。 */
  private sendRealtimeAudio(buf: ArrayBuffer): boolean {
    const now = Date.now()
    const { accepted } = this.playback.pushStreamChunk(buf, this.phaseNow() === 'live' ? 'live' : 'consecutive')
    if (!accepted) return false
    // S35-8: 送出成功分だけをaiチャンネルへ録音(=S4-6の「実際に流そうとした音声」)
    if (this.phaseNow() === 'live') this.aiAudio.pushLiveChunk(buf)
    else this.aiAudio.pushStreamChunk(buf)
    this.recordAiOutput(now, now)
    return true
  }

  /** S19-2: 一括WAVは送出時刻から再生尺までを1区間として記録する。 */
  private sendTtsAudio(buf: ArrayBuffer, durationMs?: number): boolean {
    const now = Date.now()
    this.ttsSentAt = now
    this.ttsAudioBytes += buf.byteLength
    this.aiAudio.pushTtsWav(Buffer.from(buf.slice(0))) // S35-8: TTS一括WAVもaiチャンネルへ
    this.recordAiOutput(now, now + (durationMs ?? 0))
    // 完了(排水/フェイルクローズ即時完了)はonTtsDone→onPlaybackDoneで届く(R10)
    void this.playback.playTts(Buffer.from(buf)).catch((err: unknown) => {
      this.onMessage?.(`AI音声の再生開始に失敗: ${(err as Error).message}`)
      this.onPlaybackDone()
    })
    return true
  }

  /** ListenのLogArbiterが参照する読み取り専用スナップショット。 */
  aiOutIntervals(): AiOutInterval[] {
    this.pruneAiOutput(Date.now())
    return this.aiOutput.map((interval) => ({ ...interval }))
  }

  private recordAiOutput(startMs: number, endMs: number): void {
    this.pruneAiOutput(startMs)
    const last = this.aiOutput.at(-1)
    if (last && startMs - last.endMs <= config.listen.logArbiter.aiOutMergeGapMs) {
      last.endMs = Math.max(last.endMs, endMs)
      return
    }
    this.aiOutput.push({ startMs, endMs })
  }

  private pruneAiOutput(nowMs: number): void {
    const { windowMs, aiOutTailMs } = config.listen.logArbiter
    const cutoff = nowMs - windowMs
    this.aiOutput = this.aiOutput.filter(
      (interval) => interval.endMs + aiOutTailMs >= cutoff
    )
  }

  // ---- S14: 流量監視 ----

  /** S9-5/S14-3: E2EデバッグAPI用のホップ別カウンタ(再生側はネイティブ再生の観測値) */
  flowCounters(): {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    playerChunksOut: number
    playedFrames: number
    underruns: number
    rebuffers: number
    pushPeak: number
    routed: boolean | null
  } {
    const playbackCounters = this.playback.counters()
    return {
      micFramesIn: this.flowMicFramesIn,
      gateFramesOut: this.flowGateFramesOut,
      rtAudioBytes: this.rtAudioBytes,
      playerChunksOut: playbackCounters.chunksOut,
      playedFrames: playbackCounters.playedFrames,
      underruns: playbackCounters.underruns,
      rebuffers: playbackCounters.rebuffers,
      pushPeak: playbackCounters.pushPeak,
      routed: playbackCounters.routed
    }
  }

  /** S14-2: 2秒ごとに流量スナップショットを監視し、停滞issueへ対処する */
  private startFlowWatch(): void {
    this.stopFlowWatch()
    this.flowMonitor.reset()
    this.flowTimer = setInterval(() => {
      const phase = this.phaseNow()
      if (phase !== 'recording' && phase !== 'live') return
      const issues = this.flowMonitor.observe({
        atMs: Date.now(),
        micFramesIn: this.flowMicFramesIn,
        voicedFramesIn: this.flowVoicedFramesIn,
        gateFramesOut: this.flowGateFramesOut,
        rtAudioBytesIn: this.rtAudioBytes,
        playerChunksOut: this.playback.counters().chunksOut,
        ...(phase === 'live' ? { playerPlayedFrames: this.playback.counters().playedFrames } : {})
      })
      for (const issue of issues) this.handleFlowIssue(issue, phase)
    }, 2_000)
  }

  private stopFlowWatch(): void {
    if (this.flowTimer) clearInterval(this.flowTimer)
    this.flowTimer = null
  }

  private handleFlowIssue(issue: FlowIssue, phase: 'recording' | 'live'): void {
    // S17-3: liveの送信はVoiceAgentが独立監視する。mainは受信/再生停滞だけを扱う。
    if (phase === 'live' && issue !== 'playback-stalled') return
    switch (issue) {
      case 'mic-stalled':
        this.onMessage?.('⚠ マイク入力が届いていません(デバイス接続・マイク権限をご確認ください)')
        break
      case 'gate-blocked':
        // S8-16(v8): InputGateは閉時もゼロを送出する(時間軸維持)ため堰き止めは構造上
        // 発生しない。ルール自体は純ロジックとして残し、発火したら実装バグとして警告する
        if (phase !== 'live') return
        this.onMessage?.('⚠ 送出ゲートの異常を検知しました(発生しないはずの状態です)')
        break
      case 'playback-stalled':
        // S8-9: 逐次通訳のrecording中は意図したバッファリングなので対象外
        if (phase !== 'live') return
        this.onMessage?.('⚠ 再生経路が詰まっています(自動復旧を試みます)')
        // ネイティブプレイヤーを即時停止(次chunkで再spawn=世代交代。rendererは
        // SPEAK_PLAYBACK_POSITIONのgeneration変化で保持マーカーを破棄する)
        this.playback.endStream(true)
        // S18-1: プレイヤー作り直しで再生位置が0へ戻るため、カラオケの送出バイト基準も揃える
        this.live.resetPlaybackProgress()
        break
    }
  }

  // ---- フェーズ状態機械(横断関心事の副作用は既存順序を維持) ----

  private setState(s: SpeakState): void {
    const previousPhase = this.state.phase
    this.state = s
    // S4-7: 結果(terminal)が出た = その開始の試みは終わった。以後は準備中と表示しない
    if (s.phase === 'idle' && s.terminal && this.startRequest?.lane === 'recording') this.startRequest.preparing = false
    if (s.phase === 'idle') {
      // S35 Phase2: 発話サイクルの後始末。記録された発話はbeginDelivery時点でcommit済みで、
      // ここに残るのは未送出・空発話の断片だけ(次発話へ持ち越さない)
      this.utterStartedWallMs = null
      this.utterEndedWallMs = null
      this.aiAudio.discardUtterance()
      // 長押しは1発話の押し方。次の発話(タップ開始など)へ持ち越すと、無関係な「離す」で確定・取消が起きる
      this.holdMode = false
    }
    if (s.phase === 'idle') this.live.clearReconnect()
    if (s.phase !== 'live') this.live.stopContextRefresh()
    // S14: 通訳入力区間(recording/live)の開始で流量監視を張り、idleで畳む
    if ((s.phase === 'recording' || s.phase === 'live') && s.phase !== previousPhase) {
      this.startFlowWatch()
    }
    if (s.phase === 'idle') this.stopFlowWatch()
    if (s.phase === 'idle' || s.phase !== previousPhase) this.armPhaseWatchdog(s.phase)
    if (s.phase === 'idle' && this.virtualMicHealthCheck) {
      clearTimeout(this.virtualMicHealthCheck)
      this.virtualMicHealthCheck = null
    }
    if (s.phase === 'idle') {
      this.interpreterPath = undefined
      this.interpreterPathGeneration += 1
    }
    // AP-94: 言語切替のdrain待ち(drainCommittedLiveForLanguageSwap)は、排水完了以外の
    // idle遷移(明示OFF・会議停止・Local化・relay lane停止・quit・stalled復旧)でも必ず解く。
    // 解かないとSpeakLanguageSwitchBoundaryが永久pendingになり、以後の言語変更と
    // 同時通訳ONが無応答になる(再起動まで回復不能)。
    if (s.phase === 'idle' && this.liveLanguageDrainResolver) {
      const resolve = this.liveLanguageDrainResolver
      this.liveLanguageDrainResolver = null
      resolve()
    }
    // S6-8: idle復帰で必ず既定入力を実マイクへ戻す(barge-in・ウォッチドッグ経由でも漏れない)
    if (s.phase === 'idle' && previousPhase !== 'idle') void this.requestRouteOff()
    this.publishState()
    this.onPhase?.(s.phase)
    if (s.phase === 'idle' && this.idleWaiters.size > 0) {
      const waiters = [...this.idleWaiters]
      this.idleWaiters.clear()
      for (const resolve of waiters) resolve()
    }
  }

  /**
   * R11-2(v4) / T81①: 会議アプリが仮想マイクを実際に読んでいるかを確認する。
   * 逐次は開始時の1回、liveは区間中も `liveRecheckMs` ごとに繰り返す。
   */
  private armVirtualMicHealthCheck(delayMs = config.speak.routeHealth.firstCheckMs): void {
    if (this.virtualMicHealthCheck) clearTimeout(this.virtualMicHealthCheck)
    this.virtualMicHealthCheck = setTimeout(() => {
      this.virtualMicHealthCheck = null
      void this.checkVirtualMicHealth()
    }, delayMs)
  }

  private async checkVirtualMicHealth(): Promise<void> {
    const generation = this.interpreterPathGeneration
    const current = (): boolean => this.isInterpreterActive() && generation === this.interpreterPathGeneration
    try {
      if (!current()) return
      // S6-14(v3): 会議アプリが実際に読んでいる入力で判定する。観測できない環境だけ v2 の判定へ落ちる
      let view = await interpreterPathVerdict()
      if (!current()) return
      if (!view) {
        const inUse = await virtualMicInUse()
        if (!current()) return
        view = { state: inUse ? 'ok' : 'no_reader', apps: [] }
      }
      // T81②: 状態が変わったときだけ通知する(通訳区間ごとの再鳴動=麻痺の防止)
      const { state, notify } = applyRoutePath(
        this.routeHealth,
        view.state === 'raw_mic' ? 'raw_mic' : view.state === 'no_reader' ? 'unreachable' : 'ok'
      )
      this.routeHealth = state
      if (notify) {
        this.onMessage?.(state === 'raw_mic'
          ? '⚠️ 会議アプリが実マイクを直接読んでいます。生声が相手に届く状態です。会議アプリのマイク設定を「システムと同一(Same as System)」にしてください'
          : '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)')
      }
      // 漏れを見つけても live は止めない: 止めても会議アプリは実マイクを読み続け、設定が直った瞬間から
      // AI 訳を届けられなくなるだけ。代わりに、いま相手に届いているものを表示から隠さない(S6-14 v3)
      this.publishInterpreterPath(view)
    } catch {
      // 経路ヘルス確認の失敗で通訳動作を止めない(状態も更新せず次回の観測に委ねる)
    } finally {
      // T81①: liveは区間が長く、開始時の1回では「通訳開始後の会議参加」を捕まえられない。
      // 確認が例外で落ちた場合も監視を絶やさない
      if (this.phaseNow() === 'live' && generation === this.interpreterPathGeneration) {
        this.armVirtualMicHealthCheck(config.speak.routeHealth.liveRecheckMs)
      }
    }
  }

  private publishInterpreterPath(view: InterpreterPathView): void {
    const previous = this.interpreterPath
    this.interpreterPath = view
    const unchanged = previous?.state === view.state && previous.apps.join('\n') === view.apps.join('\n')
    if (!unchanged && this.state.phase === 'live') this.publishState()
  }

  private isInterpreterActive(): boolean {
    return (
      this.state.phase === 'recording' ||
      this.state.phase === 'translating' ||
      this.state.phase === 'speaking' ||
      this.state.phase === 'live'
    )
  }

  /** D-10: 現在のフェーズウォッチドッグの期限(絶対時刻)。Listen の保険はこれより先に発火しない */
  phaseWatchdogDeadline(): number | null {
    return this.phaseWatchdog ? this.phaseWatchdogDeadlineAt : null
  }

  private armPhaseWatchdog(phase: SpeakState['phase'], ttsDurationMs?: number): void {
    if (this.phaseWatchdog) clearTimeout(this.phaseWatchdog)
    this.phaseWatchdog = null
    const timeoutMs = phaseTimeoutMs(phase, ttsDurationMs)
    if (timeoutMs === null) return
    this.phaseWatchdogDeadlineAt = Date.now() + timeoutMs
    this.phaseWatchdog = setTimeout(() => {
      this.phaseWatchdog = null
      if (this.phaseNow() !== phase) return
      this.recoverFromTimeout()
    }, timeoutMs)
  }

  private recoverFromTimeout(): void {
    const stalledPhase = this.state.phase
    // The same terminal path invalidates starts and utterance scopes before
    // any cleanup await. Recovery must not leave a second way to revive work.
    void this.cancelNow(true, 'stalled').catch((error: unknown) => {
      this.onMessage?.(`通訳の停止処理に失敗: ${(error as Error).message}`)
    })
    // S31-5改(S33-4b): 旧「rendererが再生しなかった」事故クラスは再生のmain移設で消滅した。
    // 残る同型はネイティブ再生の完了未達(ヘルパーの停滞・デバイス異常)なので原因を明示する
    const playbackNeverAcked = stalledPhase === 'speaking' && this.playbackAckAt < this.ttsSentAt
    this.onMessage?.(
      playbackNeverAcked
        ? 'AI音声を送出しましたが再生完了を検知できませんでした(ネイティブ再生の停滞。相手に届いていない可能性があります)'
        : '通訳モードを自動復帰しました(タイムアウト)'
    )
  }
}
