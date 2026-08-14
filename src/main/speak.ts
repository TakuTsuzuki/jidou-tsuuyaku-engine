import { app, type BrowserWindow } from 'electron'
// S33-3: デバイス操作はhelperProcessesの管轄(切替=実行権acquireDeviceOps / 読み取り=非排他API)
import { acquireDeviceOps, audioDeviceStatus, virtualMicInUse } from './helperProcesses'
import { AudioRouteManager } from './speak/audioRoute'
import { ConsecutiveInterpreter } from './speak/consecutive'
import { LiveInterpreter } from './speak/live'
import { profilePromptSection } from './pipeline/profile/inject'
import { loadProfile } from './pipeline/profile/store'
import { IPC } from '@shared/ipc'
import { isWindowUsable, sendToWindow } from './ipcSend'
import type { Lang, ListenOptions, SpeakState } from '@shared/types'
import { config } from './config'
import type { RealtimeTranslateSession } from './pipeline/translate/realtimeSpeech'
import { getLlm, getProcessingMode } from './pipeline/llm'
import { isCloudSttActive } from './cloudHealth'
import type { ContextStore } from './pipeline/context/ContextStore'
import { phaseTimeoutMs as machinePhaseTimeoutMs } from '@shared/speakMachine'
import { resolveLiveEngine, type LiveEngineKind } from './pipeline/simul'
import { FlowMonitor, type FlowIssue } from '@shared/flowMonitor'
import { PTT_DOUBLE_TAP_MS, PTT_HOLD_MS } from '@shared/ptt'
import { SILENT_INPUT_RMS } from '@shared/micRouting'
import { rmsInt16 } from '@shared/pcm'
import type { SpeakTranscriptDraft } from './speak/transcriptAgent'
import type { AiOutInterval } from '@shared/logArbiter'
import { resolveVirtualMicName } from '@shared/virtualMic'
import { applyRouteHealth, type RouteHealthState } from '@shared/routeHealth'

export const SPEAK_PHASE_TIMEOUT_MS = config.speak.phaseTimeoutMs

const isVirtualMicDeviceName = (name: string): boolean =>
  resolveVirtualMicName([name], config.virtualMic.candidates) !== null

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
  private phaseWatchdog: ReturnType<typeof setTimeout> | null = null
  private virtualMicHealthCheck: ReturnType<typeof setTimeout> | null = null
  /**
   * T81②: 経路ヘルスの直近の観測。**idleでも捨てない** —— 捨てると通訳区間の
   * たびに「初回の到達不能」として再通知され、抑制が効かなくなる
   */
  private routeHealth: RouteHealthState = 'unknown'

  // Fnキー判定用
  private fnDownAt = 0
  private lastTapAt = 0
  private fnCombo = false
  private holdMode = false

  /** S8: Realtimeセッションは逐次レーンとliveレーンで共有の単一スロット */
  private rt: RealtimeTranslateSession | null = null
  private rtLastEventAt = 0
  /**
   * startRecording/startLiveのawait中にcancel・stopLive等が割り込んだかを判定する世代カウンタ。
   * セマンティクス(どこでインクリメントするか)は speakRecovery S8-13 の前提のため変更しない。
   */
  private liveStartGeneration = 0
  // S14: 音声流量の自己監視(mic→gate→RT→renderer→worklet)
  private flowMonitor = new FlowMonitor()
  private flowTimer: ReturnType<typeof setInterval> | null = null
  private flowMicFramesIn = 0
  private flowVoicedFramesIn = 0
  private flowGateFramesOut = 0
  private flowRendererChunksOut = 0
  private flowWorkletPushed = 0
  private flowUnderruns = 0
  private flowRebuffers = 0
  private flowPushPeak = 0
  private flowRouted: boolean | null = null
  /** S9-5: Realtimeから受信した翻訳音声の累計バイト数。 */
  public rtAudioBytes = 0
  /**
   * S30-7: 逐次通訳でrendererへ送出したTTS音声(WAV)の累計バイト数。
   * rtAudioBytesはrealtimeレーン専用の受信カウンタで、TTSレーンの送出は数えない。
   * 「AI音声を相手へ送ったか」の検証(V3)はこの2つの合計で判定する
   */
  public ttsAudioBytes = 0
  /** S19-2: rendererへ実際に送出したAI音声の壁時計区間 */
  private aiOutput: AiOutInterval[] = []
  /** S31-5: 直近にTTS音声を送出した時刻(rendererの再生応答が返るかの判定に使う) */
  private ttsSentAt = 0
  /** S31-5: rendererから最後に再生完了が返った時刻 */
  private playbackAckAt = 0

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
    /** 発話完了の通知(発言ログ・議事録への記録に使う) */
    private onSpoken?: (source: string, spoken: string) => void,
    /** ステータスメッセージ表示(エラー通知) */
    private onMessage?: (message: string) => void,
    /** 通訳モード区間の実マイク名通知(S4-3。null=区間終了) */
    private onInterpreterMic?: (label: string | null) => void,
    /** S17-5: live S-Tが生成する投機partial/final segment。 */
    private onTranscript?: (draft: SpeakTranscriptDraft) => void,
    /**
     * S33-3: 仮想マイクルートの注入口(テスト用)。省略時=アプリ本体はデバイス操作の
     * 実行権(アプリ内で同時に1系統だけ)を取得して生成するため、2つ目の
     * SpeakControllerを実行権つきで作ろうとすると実行時に落ちる(意図どおり)
     */
    route?: AudioRouteManager
  ) {
    this.route = route ?? new AudioRouteManager(acquireDeviceOps('audio-route'))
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
      targetLang: () => this.targetLang(),
      nextGeneration: () => ++this.liveStartGeneration,
      startSuperseded: (generation) => this.recordingStartSuperseded(generation),
      enterRoute: () => this.enterInterpreterRoute(),
      exitRoute: () => this.exitInterpreterRoute(),
      armVirtualMicHealthCheck: () => this.armVirtualMicHealthCheck(),
      armSpeakingWatchdog: (ttsDurationMs) => this.armPhaseWatchdog('speaking', ttsDurationMs),
      cancel: () => this.cancel(),
      onMessage: (message) => this.onMessage?.(message),
      onSpoken: (source, spoken) => this.onSpoken?.(source, spoken)
    })
    // S6-8(v5): 既定入力の奪い返し(BT/他アプリ)をユーザーへ可視化する
    this.route.onDriftMessage = (message) => this.onMessage?.(message)
    this.live = new LiveInterpreter({
      win: () => this.win(),
      phaseNow: () => this.phaseNow(),
      getRt: () => this.rt,
      setRt: (rt) => {
        this.rt = rt
      },
      buildContext: () => this.buildInterpreterContext(),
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
      sendRealtimeAudio: (buf) => this.sendRealtimeAudio(buf),
      setState: (s) => this.setState(s),
      onMessage: (message) => this.onMessage?.(message),
      onDebugText: (kind, text) => this.onDebugText?.(kind, text),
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
    if (this.state.phase === 'recording' && this.holdMode) this.commitRecording()
  }

  /** void文脈からの録音開始。失敗をunhandledRejectionにせずユーザーへ通知する(R10) */
  private beginRecording(): void {
    this.consecutive.startRecording().catch((err: unknown) => {
      this.onMessage?.(`通訳モードの開始に失敗: ${(err as Error).message}`)
    })
  }

  /** void文脈からの確定処理。失敗時は通知して状態機械をidleへ戻す(R10) */
  private commitRecording(): void {
    this.consecutive.stopAndTranslate().catch((err: unknown) => {
      this.onMessage?.(`通訳の確定処理に失敗: ${(err as Error).message}`)
      this.cancel()
    })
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
  private readonly route: AudioRouteManager

  /** アプリ終了時: 保持中でも必ず既定入力を復元する(index.tsのwill-quitから) */
  releaseAudioRoute(): Promise<void> {
    return this.route.releaseAll()
  }

  /** S6-8: 通訳モード区間の既定入力切替(→仮想マイク)。会議アプリへは無音になり生声が漏れない */
  private async enterInterpreterRoute(): Promise<boolean> {
    try {
      const r = await this.route.enter()
      this.onInterpreterMic?.(r.ok ? r.realMicName : null)
      if (!r.ok && r.reason) this.onMessage?.(`通訳モード: ${r.reason}(AI音声は相手に届きません)`)
      return r.ok
    } catch (err) {
      this.onMessage?.(`通訳モードの入力切替に失敗: ${(err as Error).message}`)
      return false
    }
  }

  /** 通訳モード終了時の復元(冪等。E2E注入時はデバイス未変更なので何も起きない) */
  private exitInterpreterRoute(): void {
    this.onInterpreterMic?.(null)
    void this.route.exit().catch(() => {})
  }

  /**
   * startRecordingのawait中にstartLive・cancel等が割り込んだかの判定。
   * 割り込まれていた場合、liveへ遷移済みなら経路はliveが管理するため触らず、
   * idleへ戻っていたら自分が切り替えた既定入力を復元して破棄する。
   */
  private recordingStartSuperseded(generation: number): boolean {
    if (generation === this.liveStartGeneration && this.state.phase === 'idle') return false
    if (this.state.phase === 'idle') this.exitInterpreterRoute()
    return true
  }

  // ---- マイク入力のディスパッチ ----

  /** S17-3/S33-4a: マイク音声(mainのネイティブ取込セッション由来)は逐次通訳のみ。
   *  liveはVoiceAgentが実マイクを直接取得する。 */
  pushAudio(frame16: ArrayBuffer, frame24: ArrayBuffer): void {
    if (this.state.phase !== 'recording') return
    this.flowMicFramesIn += 1
    // S14-2(v2): 有声フレーム数(gate-blocked誤検知の防止。無音保留は堰き止めではない)
    if (rmsInt16(new Int16Array(frame16)) > SILENT_INPUT_RMS) this.flowVoicedFramesIn += 1
    if (this.rt) {
      this.rt.sendAudio24(frame24)
      this.flowGateFramesOut += 1
    } else {
      this.consecutive.sendSttAudio(frame16)
      this.flowGateFramesOut += 1
    }
  }

  // ---- 同時通訳(live)の開始/停止 ----

  /** S8-10/S16: Listen連動の同時通訳セッションを開始する(engineOverrideはE2E/デバッグ用)。 */
  async startLive(engineOverride?: LiveEngineKind): Promise<void> {
    if (this.phaseNow() === 'live') return
    // S30-6: ローカルモードでは同時通訳を提供しない(オンデバイスLLMでは同時通訳の
    // パフォーマンスが出ないためのユーザー仕様決定 2026-08-11)。逐次通訳は利用可
    if (getProcessingMode() === 'local') {
      this.onMessage?.(
        '同時通訳はクラウド(ハイパフォーマンス)モード専用です(⚙設定で切替)。ローカルでは逐次通訳(通訳キー)をご利用ください'
      )
      return
    }
    // S32-4: クラウド非活性(オフライン/キー無し)でも開始しない(既存どおり同時通訳は
    // クラウド専用=S30-6の判定をクラウド活性まで拡張。実効モードの反映はidle境界=S20-1
    // なので、切替前の隙間をここで塞ぐ)。engineOverride(デバッグAPI/E2E=S16-4)は
    // 逃がし弁として素通しする(S16-7のキー無しsimul検証等)
    if (!engineOverride && !isCloudSttActive()) {
      this.onMessage?.(
        '⚠ クラウドなし(オフラインまたはAPIキー未設定)のため同時通訳を開始できません。接続とAPIキーをご確認ください'
      )
      return
    }
    // S8-10(v3): 会話中の任意タイミングでONできる。逐次通訳の実行中は中断(barge-in)して切り替える
    const interruptedConsecutive = this.phaseNow() !== 'idle'
    if (interruptedConsecutive) this.cancel()
    const generation = ++this.liveStartGeneration
    // cancelの復元はdesired-state queueで非同期。実マイク名解決の前に完了を待つ。
    if (interruptedConsecutive) {
      await this.route.exit()
      if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') return
    }
    const llm = await getLlm('live')
    if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') return
    // S16: エンジン解決。realtime=検証済みOpenAIキー必須(従来仕様)/simul=LLMがあれば動く
    const engine =
      engineOverride ??
      resolveLiveEngine(config.speak.liveEngine, {
        hasOpenAiKey: !!llm && !llm.local,
        hasLlm: !!llm,
        localMode: getProcessingMode() === 'local'
      })
    if (engine === 'realtime' && (!llm || llm.local)) {
      this.onMessage?.('同時通訳には検証済みのOpenAIキーが必要です(⚙設定)')
      return
    }
    if (engine === 'simul' && !llm) {
      this.onMessage?.('同時通訳にはLLMが必要です(⚙でOpenAIキーを設定するかApple Intelligenceを有効化)')
      return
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
        let device = status.devices.find((candidate) => candidate.uid === status.defaultInput)
        if (!device || device.inputs <= 0 || isVirtualMicDeviceName(device.name)) {
          device = status.devices.find(
            (candidate) => candidate.inputs > 0 && !isVirtualMicDeviceName(candidate.name)
          )
        }
        if (!device) {
          this.onMessage?.('同時通訳の実マイクを解決できません(実マイクが見つかりません)')
          return
        }
        deviceName = device.name
      } catch (err) {
        this.onMessage?.(`同時通訳の実マイク解決に失敗: ${(err as Error).message}`)
        return
      }
    }
    if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') return

    const interpreterRouteReady = await this.enterInterpreterRoute()
    if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') {
      // stopLiveが非同期開始待ちを取り消した場合も、既に切り替えた入力は必ず復元する。
      if (this.phaseNow() === 'idle') this.exitInterpreterRoute()
      return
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
      if (interpreterRouteReady) this.armVirtualMicHealthCheck()
    } catch (err) {
      this.onMessage?.(`同時通訳の開始に失敗: ${(err as Error).message}`)
      this.rt = null
      this.live.closeSession()
      this.exitInterpreterRoute()
      this.setState({ phase: 'idle' })
    }
  }

  /** S8-10: liveの入力を止め、rendererの残音は再生しきって終了する。 */
  stopLive(): void {
    this.liveStartGeneration += 1
    if (this.phaseNow() !== 'live') return
    this.live.clearReconnect()
    this.live.resetFailures()
    this.rt = null
    this.live.closeSession()
    sendToWindow(this.win(), IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    this.setState({ phase: 'idle' })
    this.onMessage?.('同時通訳OFF: 生声のみに戻しました')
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
  commitText(text: string): Promise<void> {
    return this.consecutive.commitText(text)
  }

  /** rendererの再生終了通知 */
  onPlaybackDone(): void {
    // S31-5: rendererが実際に再生したことの唯一の証拠
    this.playbackAckAt = Date.now()
    if (this.state.phase === 'speaking') this.setState({ phase: 'idle' })
  }

  cancel(): void {
    this.liveStartGeneration += 1
    this.live.clearReconnect()
    this.consecutive.cancelTts()
    this.consecutive.clearPending()
    const wasLive = this.phaseNow() === 'live'
    if (wasLive) {
      this.rt = null
      this.live.closeSession()
      sendToWindow(this.win(), IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
    } else {
      const rt = this.rt
      if (rt) {
        this.rt = null
        rt.close()
        sendToWindow(this.win(), IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
      }
    }
    this.consecutive.closeStt()
    this.consecutive.releaseFinalWaiter()
    this.setState({ phase: 'idle' })
  }

  // ---- helpers ----

  /** メソッド跨ぎのTS narrowingを避けて現在フェーズを読む */
  phaseNow(): SpeakState['phase'] {
    return this.state.phase
  }

  /** V5専用: ウォッチドッグ検証のため状態機を意図的に詰ませる */
  debugForcePhase(phase: 'speaking' | 'recording' | 'idle'): void {
    if (phase === 'speaking') this.setState({ phase, text: 'E2E forced phase' })
    else if (phase === 'recording') this.setState({ phase, partial: '' })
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


  /** S9-6拡張: JIDO_DEBUG時のみindex.tsが設定する送出音声の傍受口(デバッグ録音用) */
  onDebugAudioOut?: (buf: ArrayBuffer) => void

  /** S9-6拡張v3: JIDO_DEBUG時のみindex.tsが設定する内部テキストの傍受口(dbg-texts JSONL用) */
  onDebugText?: (kind: 'source' | 'spoken', text: string) => void

  /** S9-6拡張: 内部テキストの観測(認識ソース/送出訳。読み取り専用/state用) */
  debugTexts(): { source: string; spoken: string } {
    // live中はliveレーンの入力書き起こし/送出訳(v3で追加)、それ以外は逐次レーンの値
    return this.phaseNow() === 'live' ? this.live.textsNow() : this.consecutive.textsNow()
  }

  private sendRealtimeAudio(buf: ArrayBuffer): boolean {
    const win = this.win()
    if (!isWindowUsable(win)) return false
    const now = Date.now()
    this.onDebugAudioOut?.(buf)
    if (!sendToWindow(win, IPC.M2R.SPEAK_AUDIO_CHUNK, buf)) return false
    this.recordAiOutput(now, now)
    this.flowRendererChunksOut += 1
    return true
  }

  /** S19-2: 一括WAVは送出時刻から再生尺までを1区間として記録する。 */
  private sendTtsAudio(buf: ArrayBuffer, durationMs?: number): boolean {
    const win = this.win()
    if (!isWindowUsable(win)) return false
    const now = Date.now()
    if (!sendToWindow(win, IPC.M2R.TTS_AUDIO, buf)) return false
    this.ttsSentAt = now
    this.ttsAudioBytes += buf.byteLength
    this.recordAiOutput(now, now + (durationMs ?? 0))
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

  /** S14: rendererからのworklet投入カウンタ報告(累計値+投入ピーク+仮想マイク経路状態) */
  reportWorkletPushed(
    workletPushed: number,
    underruns = 0,
    rebuffers = 0,
    pushPeak = 0,
    routed: boolean | null = null
  ): void {
    if (Number.isFinite(workletPushed)) this.flowWorkletPushed = workletPushed
    if (Number.isFinite(underruns)) this.flowUnderruns = underruns
    if (Number.isFinite(rebuffers)) this.flowRebuffers = rebuffers
    if (Number.isFinite(pushPeak) && pushPeak > this.flowPushPeak) this.flowPushPeak = pushPeak
    this.flowRouted = routed
  }

  /** S9-5/S14-3: E2EデバッグAPI用のホップ別カウンタ */
  flowCounters(): {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    rendererChunksOut: number
    workletPushed: number
    underruns: number
    rebuffers: number
    pushPeak: number
    routed: boolean | null
  } {
    return {
      micFramesIn: this.flowMicFramesIn,
      gateFramesOut: this.flowGateFramesOut,
      rtAudioBytes: this.rtAudioBytes,
      rendererChunksOut: this.flowRendererChunksOut,
      workletPushed: this.flowWorkletPushed,
      underruns: this.flowUnderruns,
      rebuffers: this.flowRebuffers,
      pushPeak: this.flowPushPeak,
      routed: this.flowRouted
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
        rendererChunksOut: this.flowRendererChunksOut,
        workletPushed: this.flowWorkletPushed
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
        sendToWindow(this.win(), IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
        // S18-1: プレイヤー作り直しで再生位置が0へ戻るため、カラオケの送出バイト基準も揃える
        this.live.resetPlaybackProgress()
        break
    }
  }

  // ---- フェーズ状態機械(横断関心事の副作用は既存順序を維持) ----

  private setState(s: SpeakState): void {
    const previousPhase = this.state.phase
    this.state = s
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
    // S6-8: idle復帰で必ず既定入力を実マイクへ戻す(barge-in・ウォッチドッグ経由でも漏れない)
    if (s.phase === 'idle' && previousPhase !== 'idle') this.exitInterpreterRoute()
    sendToWindow(this.win(), IPC.M2R.SPEAK_STATE, s)
    this.onPhase?.(s.phase)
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
    try {
      if (!this.isInterpreterActive()) return
      const inUse = await virtualMicInUse()
      if (!this.isInterpreterActive()) return
      // T81②: 状態が変わったときだけ通知する(通訳区間ごとの再鳴動=麻痺の防止)
      const { state, notify } = applyRouteHealth(this.routeHealth, inUse)
      this.routeHealth = state
      if (notify) {
        this.onMessage?.(
          '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)'
        )
      }
    } catch {
      // 経路ヘルス確認の失敗で通訳動作を止めない(状態も更新せず次回の観測に委ねる)
    } finally {
      // T81①: liveは区間が長く、開始時の1回では「通訳開始後の会議参加」を捕まえられない。
      // 確認が例外で落ちた場合も監視を絶やさない
      if (this.phaseNow() === 'live') {
        this.armVirtualMicHealthCheck(config.speak.routeHealth.liveRecheckMs)
      }
    }
  }

  private isInterpreterActive(): boolean {
    return (
      this.state.phase === 'recording' ||
      this.state.phase === 'translating' ||
      this.state.phase === 'speaking' ||
      this.state.phase === 'live'
    )
  }

  private armPhaseWatchdog(phase: SpeakState['phase'], ttsDurationMs?: number): void {
    if (this.phaseWatchdog) clearTimeout(this.phaseWatchdog)
    this.phaseWatchdog = null
    const timeoutMs = phaseTimeoutMs(phase, ttsDurationMs)
    if (timeoutMs === null) return
    this.phaseWatchdog = setTimeout(() => {
      this.phaseWatchdog = null
      if (this.phaseNow() !== phase) return
      this.recoverFromTimeout()
    }, timeoutMs)
  }

  private recoverFromTimeout(): void {
    this.live.clearReconnect()
    this.live.closeSession()
    this.consecutive.cancelTts()
    this.consecutive.clearPending()
    const rt = this.rt
    this.rt = null
    rt?.close()
    this.consecutive.closeStt()
    this.consecutive.releaseFinalWaiter()
    sendToWindow(this.win(), IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
    const stalledPhase = this.state.phase
    this.setState({ phase: 'idle' })
    // S31-5: speakingで固まるのは「送ったのにrendererが再生しなかった」が典型。
    // 画面が壊れて購読ごと消えても mainの送信は成功し続けるため、
    // 一般的なタイムアウト文言だと**無音の原因がユーザーに一生わからない**
    const playbackNeverAcked = stalledPhase === 'speaking' && this.playbackAckAt < this.ttsSentAt
    this.onMessage?.(
      playbackNeverAcked
        ? 'AI音声を送出しましたが画面側で再生されませんでした(相手に届いていません)。画面を再読み込み(⌘R)してください'
        : '通訳モードを自動復帰しました(タイムアウト)'
    )
  }
}
