import { app, type BrowserWindow } from 'electron'
import { interpreterOff, interpreterOn, isVirtualMicInUse } from './audioSetup'
import { profilePromptSection } from './pipeline/profile/inject'
import { loadProfile } from './pipeline/profile/store'
import { IPC } from '@shared/ipc'
import type { Lang, ListenOptions, SpeakState } from '@shared/types'
import { acceptInterpreterUtterance, holdRealtimeAudio } from '@shared/micRouting'
import { config } from './config'
import {
  chooseSpeakLane,
  RealtimeTranslateSession
} from './pipeline/translate/realtimeSpeech'
import { LocalWhisperStt } from './pipeline/stt/localWhisper'
import type { SttSession } from './pipeline/stt/SttProvider'
import { LlmTranslator } from './pipeline/translate/openai'
import { getLlm } from './pipeline/llm'
import { createTts } from './pipeline/tts'
import type { TtsProvider } from './pipeline/tts/TtsProvider'
import type { ContextStore } from './pipeline/context/ContextStore'
import { loadSettings } from './settings'
import { SilenceGate } from '@shared/silenceGate'
import { FlowMonitor, type FlowIssue } from '@shared/flowMonitor'
import { diagnoseOutputGap, GAP_CAUSE_LABEL, GapDetector } from '@shared/signalGap'
import { rmsInt16 } from '@shared/pcm'
import { startSignalMonitor, type SignalMonitorHandle } from './pipeline/capture/signalMonitor'
import { PCM_FRAME_BYTES, PCM_FRAME_MS, toArrayBuffer } from '@shared/pcm'
import { PTT_DOUBLE_TAP_MS, PTT_HOLD_MS } from '@shared/ptt'
import { wavDurationMs } from '@shared/wav'

export const SPEAK_PHASE_TIMEOUT_MS = config.speak.phaseTimeoutMs

/** R10: フェーズごとの最大滞留時間。既知のTTS尺には再生余裕(speakingGraceMs)を加える。 */
export function phaseTimeoutMs(
  phase: SpeakState['phase'],
  ttsDurationMs?: number
): number | null {
  if (phase === 'idle' || phase === 'live') return null
  if (phase !== 'speaking' || ttsDurationMs === undefined || !Number.isFinite(ttsDurationMs)) {
    return SPEAK_PHASE_TIMEOUT_MS[phase]
  }
  return Math.min(
    SPEAK_PHASE_TIMEOUT_MS.speaking,
    Math.max(0, ttsDurationMs) + config.speak.speakingGraceMs
  )
}

/**
 * Speak=通訳モード(docs/ARCHITECTURE.md §3)。
 * UX: Fnダブルタップ(または長押し)で通訳モード開始 → 話した内容は相手に届かず溜まる
 *     (既定入力→BH16の一時切替で生声は相手に届かない, S6-8。相手の声は聞こえ続ける, S4-4)
 *     → もう一度ワンタップで確定 → 翻訳 → TTSが会議マイク(BlackHole 16ch)へ発話。
 *     再生中のタップはbarge-in(即中断)。⌥Spaceはトグル操作のフォールバック。
 */
export class SpeakController {
  private state: SpeakState = { phase: 'idle' }
  private stt: SttSession | null = null
  private tts: TtsProvider | null = null
  private parts: string[] = [] // 録音中に確定したテキスト断片
  private partial = ''
  private finalWaiter: (() => void) | null = null
  private phaseWatchdog: ReturnType<typeof setTimeout> | null = null
  private virtualMicHealthCheck: ReturnType<typeof setTimeout> | null = null
  private liveReconnectTimer: ReturnType<typeof setTimeout> | null = null

  // Fnキー判定用
  private fnDownAt = 0
  private lastTapAt = 0
  private fnCombo = false
  private holdMode = false

  // S8: リアルタイム通訳レーン(OpenAIキー設定時)
  private rt: RealtimeTranslateSession | null = null
  private rtSource = ''
  private rtSpoken = ''
  private rtLastEventAt = 0
  private rtPending: ArrayBuffer[] = []
  private rtAudioSentToRenderer = false
  private liveFailures = 0
  private liveStartGeneration = 0
  private liveGate: SilenceGate | null = null
  private liveGateBypassWarned = false
  // R12/R14: live中に会話が進んだら圧縮文脈をセッションへ再注入する
  private liveContextTimer: ReturnType<typeof setInterval> | null = null
  private lastLiveContext = ''
  // S14: 音声流量の自己監視(mic→gate→RT→renderer→worklet)
  private flowMonitor = new FlowMonitor()
  private flowTimer: ReturnType<typeof setInterval> | null = null
  private flowMicFramesIn = 0
  private flowGateFramesOut = 0
  private flowRendererChunksOut = 0
  private flowWorkletPushed = 0
  private flowUnderruns = 0
  private flowRebuffers = 0
  private liveGateForcedOpen = false
  // S14-4: 送出信号(BH16)と実マイク入力のギャップ自動検出・診断
  private outGap = new GapDetector({ voicedRms: 0.004, gapMinMs: 120, gapMaxMs: 2000 })
  private micGap = new GapDetector({ voicedRms: 0.004, gapMinMs: 120, gapMaxMs: 2000 })
  private signalMonitor: SignalMonitorHandle | null = null
  private lastMicGapAt = 0
  private underrunsAtLastGap = 0
  /** S9-5: Realtimeから受信した翻訳音声の累計バイト数。 */
  public rtAudioBytes = 0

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
    private onInterpreterMic?: (label: string | null) => void
  ) {}

  // ---- ホットキーイベント ----

  /** ⌥Space等のトグル型ショートカット */
  onHotkeyTap(): void {
    if (this.state.phase === 'live') return
    if (this.state.phase === 'idle') this.beginRecording()
    else if (this.state.phase === 'recording') this.commitRecording()
    else this.cancel() // translating/speaking中はbarge-in
  }

  /** void文脈からの録音開始。失敗をunhandledRejectionにせずユーザーへ通知する(R10) */
  private beginRecording(): void {
    this.startRecording().catch((err: unknown) => {
      this.onMessage?.(`通訳モードの開始に失敗: ${(err as Error).message}`)
    })
  }

  /** void文脈からの確定処理。失敗時は通知して状態機械をidleへ戻す(R10) */
  private commitRecording(): void {
    this.stopAndTranslate().catch((err: unknown) => {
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

  // ---- 録音 → 翻訳 → 発話 ----

  /** S6-8: 通訳モード区間の既定入力切替(→BH16)。会議アプリへは無音になり生声が漏れない */
  private async enterInterpreterRoute(): Promise<boolean> {
    try {
      const r = await interpreterOn()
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
    void interpreterOff().catch(() => {})
  }

  private async startRecording(): Promise<void> {
    if (this.state.phase !== 'idle') return
    const generation = ++this.liveStartGeneration
    this.parts = []
    this.partial = ''
    const interpreterRouteReady = await this.enterInterpreterRoute()
    if (this.recordingStartSuperseded(generation)) return
    // S8-1: 検証済みOpenAI(S2-6)なら音声→音声のリアルタイム通訳、
    // それ以外(キー無し・無効・クレジット切れ)はローカル段階パイプライン
    const llm = await getLlm()
    if (this.recordingStartSuperseded(generation)) return
    if (chooseSpeakLane(!!llm && !llm.local) === 'realtime') {
      this.startRealtimeInterpreting()
      if (interpreterRouteReady) this.armVirtualMicHealthCheck()
      return
    }
    try {
      const provider = new LocalWhisperStt(config.localWhisper)
      const stt = await provider.start({
        // S4-5: 言語は自動判定にし、自分の言語以外(=混入した相手の声)を検出言語で弾く。
        // myLangを強制すると相手の声が自言語へ幻覚変換されてゲートを通ってしまう
        language: 'auto',
        sampleRate: config.listen.stt.sampleRate,
        onEvent: (e) => {
          if (this.state.phase !== 'recording') return
          const accept = acceptInterpreterUtterance(e.lang, this.getLangs().myLang)
          if (e.isFinal) {
            if (accept) this.parts.push(e.text)
            this.partial = ''
            this.finalWaiter?.() // 破棄した確定でも待機は解除する(タイムアウト防止)
          } else {
            this.partial = accept ? e.text : ''
          }
          this.setState({ phase: 'recording', partial: this.joinedText() })
        },
        onError: (err) => {
          // R10: whisper-server死亡等を握りつぶすと120秒ウォッチドッグまで無反応になる
          if (this.phaseNow() !== 'recording') return
          this.onMessage?.(`録音中のSTTエラー: ${err.message}`)
          this.cancel()
        }
      })
      if (this.recordingStartSuperseded(generation)) {
        void stt.close()
        return
      }
      this.stt = stt
      this.setState({ phase: 'recording', partial: '' })
      if (interpreterRouteReady) this.armVirtualMicHealthCheck()
    } catch (err) {
      // enterInterpreterRoute済みのため、開始失敗時も既定入力を実マイクへ必ず復元する(S6-8)
      this.exitInterpreterRoute()
      this.setState({ phase: 'idle' })
      throw err
    }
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

  /** rendererからのPTTマイクPCMフレーム */
  pushAudio(frame: ArrayBuffer): void {
    if (this.state.phase !== 'recording' && this.state.phase !== 'live') return
    this.flowMicFramesIn += 1
    if (this.state.phase === 'live') {
      // S14-4: 実マイク入力の穴(BTドロップ等)を追加ストリームなしで検出する
      const micEv = this.micGap.observe(Date.now(), rmsInt16(new Int16Array(frame)) / 32768)
      if (micEv?.type === 'gap') this.lastMicGapAt = micEv.atMs
    }
    if (this.rt && this.state.phase === 'live') {
      // S14-2(b): gate-blocked検出後はセッション終了まで素通しへ固定する
      if (this.liveGateForcedOpen) {
        this.rt.sendAudio(frame)
        this.flowGateFramesOut += 1
        return
      }
      const gate = this.liveGate ?? this.createLiveGate()
      this.liveGate = gate
      for (const output of gate.push(frame)) {
        this.rt.sendAudio(output)
        this.flowGateFramesOut += 1
      }
      if (gate.wasBypassed() && !this.liveGateBypassWarned) {
        this.liveGateBypassWarned = true
        this.onMessage?.(
          '⚠ 区切り待ちを自動バイパスしました(マイク入力レベルが低いため)。⚙のマイク音量/距離をご確認ください'
        )
      }
    } else if (this.rt) {
      this.rt.sendAudio(frame)
      this.flowGateFramesOut += 1
    } else {
      this.stt?.sendAudio(Buffer.from(frame))
      this.flowGateFramesOut += 1
    }
  }

  /** S8-10: Listen連動の同時通訳セッションを開始する。 */
  async startLive(): Promise<void> {
    if (this.phaseNow() === 'live') return
    // S8-10(v3): 会話中の任意タイミングでONできる。逐次通訳の実行中は中断(barge-in)して切り替える
    if (this.phaseNow() !== 'idle') this.cancel()
    const generation = ++this.liveStartGeneration
    const llm = await getLlm()
    if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') return
    if (!llm || llm.local) {
      this.onMessage?.('同時通訳には検証済みのOpenAIキーが必要です(⚙設定)')
      return
    }

    const interpreterRouteReady = await this.enterInterpreterRoute()
    if (generation !== this.liveStartGeneration || this.phaseNow() !== 'idle') {
      // stopLiveが非同期開始待ちを取り消した場合も、既に切り替えた入力は必ず復元する。
      if (this.phaseNow() === 'idle') this.exitInterpreterRoute()
      return
    }
    this.clearLiveReconnect()
    this.liveFailures = 0
    this.rtPending = []
    this.rtSource = ''
    this.rtSpoken = ''
    this.liveGate = this.createLiveGate()
    this.liveGateBypassWarned = false
    try {
      this.createLiveSession()
      this.setState({ phase: 'live', text: '' })
      this.startLiveContextRefresh()
      // 開始が無通知だと「押しても何も起きない」ように見える(実地フィードバック)ため明示する
      this.onMessage?.('🌐 同時通訳ON: 原声+AI訳を相手へ送出します')
      this.startOutputSignalWatch()
      if (interpreterRouteReady) this.armVirtualMicHealthCheck()
    } catch (err) {
      this.onMessage?.(`同時通訳の開始に失敗: ${(err as Error).message}`)
      this.exitInterpreterRoute()
      this.setState({ phase: 'idle' })
    }
  }

  /** S8-10: liveの入力を止め、rendererの残音は再生しきって終了する。 */
  stopLive(): void {
    this.liveStartGeneration += 1
    if (this.phaseNow() !== 'live') return
    this.clearLiveReconnect()
    this.liveFailures = 0
    const rt = this.rt
    this.rt = null
    rt?.close()
    this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })
    this.setState({ phase: 'idle' })
    this.onMessage?.('同時通訳OFF: 生声のみに戻しました')
  }

  private createLiveSession(): void {
    this.lastLiveContext = this.buildInterpreterContext()
    const rtOpts = { context: this.lastLiveContext }
    let session: RealtimeTranslateSession
    session = new RealtimeTranslateSession(process.env.OPENAI_API_KEY ?? '', this.targetLang(), {
      onEvent: (ev) => {
        if (this.rt !== session || this.phaseNow() !== 'live') return
        if (ev.kind === 'error') {
          this.reconnectLiveAfterError(session, ev.message)
          return
        }

        this.liveFailures = 0
        this.rtLastEventAt = Date.now()
        switch (ev.kind) {
          case 'audio': {
            this.rtAudioBytes += ev.pcm.byteLength
            const buf = new ArrayBuffer(ev.pcm.byteLength)
            new Uint8Array(buf).set(ev.pcm)
            this.sendRealtimeAudio(buf)
            break
          }
          case 'outputTranscript':
            this.rtSpoken = (this.rtSpoken + ev.delta).slice(-200)
            this.setState({ phase: 'live', text: this.rtSpoken })
            break
          case 'inputTranscript':
            break
        }
      }
    }, rtOpts)
    this.rt = session
  }

  private reconnectLiveAfterError(session: RealtimeTranslateSession, message: string): void {
    if (this.rt !== session || this.phaseNow() !== 'live') return
    this.rt = null
    session.close()
    this.recordLiveFailure(message)
  }

  private recordLiveFailure(message: string): void {
    this.liveFailures += 1
    if (this.liveFailures >= 3) {
      this.clearLiveReconnect()
      this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
      this.onMessage?.(`同時通訳の再接続に3回連続で失敗しました: ${message}`)
      this.setState({ phase: 'idle' })
      return
    }

    this.clearLiveReconnect()
    this.liveReconnectTimer = setTimeout(() => {
      this.liveReconnectTimer = null
      if (this.phaseNow() !== 'live' || this.rt) return
      try {
        this.createLiveSession()
      } catch (err) {
        // 同期的な再生成失敗もWS errorと同じ連続失敗として扱う。
        this.recordLiveFailure((err as Error).message)
      }
    }, 2_000)
  }

  private clearLiveReconnect(): void {
    if (this.liveReconnectTimer) clearTimeout(this.liveReconnectTimer)
    this.liveReconnectTimer = null
  }

  /**
   * R12/R14: live中、会話の進行(ContextStoreの更新)を定期的に検出して
   * 稼働中セッションのinstructionsへ再注入する。変化がなければ送らない。
   */
  private startLiveContextRefresh(): void {
    this.stopLiveContextRefresh()
    this.liveContextTimer = setInterval(() => {
      if (this.phaseNow() !== 'live' || !this.rt) return
      const context = this.buildInterpreterContext()
      if (context === this.lastLiveContext) return
      this.lastLiveContext = context
      this.rt.updateContext(context)
    }, config.speak.realtime.contextRefreshMs)
  }

  private stopLiveContextRefresh(): void {
    if (this.liveContextTimer) clearInterval(this.liveContextTimer)
    this.liveContextTimer = null
  }

  /**
   * S8: 通訳モード開始(リアルタイムレーン)。
   * マイク音声をgpt-realtime-translateへストリームし、翻訳音声を仮想マイクへ順次送出する。
   * 入力言語は自動判定(EpiAgent同様)、出力言語は会議言語
   */
  /** R12/R13: 通訳セッションへ渡す圧縮文脈(過去会議プロファイル+当会議のローリング文脈) */
  private buildInterpreterContext(): string {
    let profile = ''
    try {
      profile = profilePromptSection(loadProfile(app.getPath('userData')), config.profile.promptMaxTokens)
    } catch {
      // プロファイル無し/破損は文脈なしで続行
    }
    const live = this.store.compressedContext(config.speak.realtime.contextMaxTokens)
    return [profile, live].filter(Boolean).join('\n\n')
  }

  private startRealtimeInterpreting(): void {
    this.rtPending = []
    this.rtAudioSentToRenderer = false
    this.rtSource = ''
    this.rtSpoken = ''
    this.rtLastEventAt = Date.now()
    const rtOpts = { context: this.buildInterpreterContext() }
    let session: RealtimeTranslateSession
    session = new RealtimeTranslateSession(process.env.OPENAI_API_KEY ?? '', this.targetLang(), {
      onEvent: (ev) => {
        // close後のWSキューから遅延到着したイベントを完全に遮断する。
        if (this.rt !== session) return
        this.rtLastEventAt = Date.now()
        switch (ev.kind) {
          case 'audio': {
            const buf = new ArrayBuffer(ev.pcm.byteLength)
            new Uint8Array(buf).set(ev.pcm)
            this.rtAudioBytes += ev.pcm.byteLength
            if (process.env.JIDO_E2E === '1') {
              console.log(`[dbg] rt audio +${ev.pcm.byteLength}B total=${this.rtAudioBytes}B (${(this.rtAudioBytes / 48000).toFixed(2)}s)`)
            }
            if (holdRealtimeAudio(this.phaseNow())) this.rtPending.push(buf)
            else if (this.sendRealtimeAudio(buf)) this.rtAudioSentToRenderer = true
            break
          }
          case 'inputTranscript':
            this.rtSource += ev.delta
            if (this.phaseNow() === 'recording') {
              this.setState({ phase: 'recording', partial: this.rtSource })
            }
            break
          case 'outputTranscript':
            this.rtSpoken += ev.delta
            if (this.phaseNow() === 'speaking') {
              this.setState({ phase: 'speaking', text: this.rtSpoken })
            }
            break
          case 'error':
            this.onMessage?.(`リアルタイム通訳エラー: ${ev.message}`)
            this.cancel()
            break
        }
      }
    }, rtOpts)
    this.rt = session
    this.setState({ phase: 'recording', partial: '' })
  }

  /**
   * S8-5: 通訳モード終了。マイク送信を止め、無音を送ってサーバVADの確定を促し、
   * 残出力をドレイン(イベント途絶800ms、最大5s)してからidleへ戻る
   */
  private async finishRealtime(): Promise<void> {
    const rt = this.rt
    if (!rt) return
    this.setState({ phase: 'speaking', text: this.rtSpoken || '…' })
    for (const buf of this.rtPending) {
      if (this.sendRealtimeAudio(buf)) this.rtAudioSentToRenderer = true
    }
    this.rtPending = []

    const { drainSilenceMs, drainMaxMs } = config.speak.realtime
    const tapAt = Date.now()
    const silence = new ArrayBuffer(PCM_FRAME_BYTES) // 50ms分のゼロPCM(サーバVADの発話終端検出用)
    while (Date.now() - tapAt < drainMaxMs) {
      if (this.phaseNow() !== 'speaking' || this.rt !== rt) return // barge-inされた
      rt.sendAudio(silence)
      await new Promise((r) => setTimeout(r, 150))
      // 最低1.5sは翻訳開始を待ち、その後イベントが途絶えたら完了とみなす
      if (Date.now() - tapAt >= 1500 && Date.now() - this.rtLastEventAt >= drainSilenceMs) break
    }
    if (this.phaseNow() !== 'speaking' || this.rt !== rt) return

    this.rt = null
    rt.close()
    this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: false })

    const source = this.rtSource.trim()
    const spoken = this.rtSpoken.trim()
    if (source || spoken) {
      this.onSpoken?.(source || spoken, spoken || source)
      if (source && spoken) {
        this.store.addStylePair({ ja: source, en: spoken, editedByUser: false, at: Date.now() })
      }
    }
    // S8-5(v2): 音声を送った場合はworkletドレイン通知までBH16入力を維持する。
    // 送出ゼロならrendererから完了通知が来ないため、従来どおり即時復帰する。
    if (!this.rtAudioSentToRenderer) this.setState({ phase: 'idle' })
  }

  private async stopAndTranslate(): Promise<void> {
    if (this.state.phase !== 'recording') return
    if (this.rt) return this.finishRealtime()

    // 残りバッファを確定(finalイベント到達を最大2.5s待つ)
    const hadPartial = this.partial.length > 0
    if (hadPartial || this.parts.length === 0) {
      await new Promise<void>((resolve) => {
        this.finalWaiter = resolve
        this.stt?.flush?.()
        setTimeout(resolve, 2500)
      })
      this.finalWaiter = null
    }
    await this.stt?.close()
    this.stt = null
    if (this.phaseNow() !== 'recording') return

    const source = this.joinedText().trim()
    if (!source) {
      this.setState({ phase: 'idle' })
      return
    }

    // 翻訳(Rewriter)。LLM未検出なら原文をそのまま読み上げ対象にする
    const target = this.targetLang()
    let translated = source
    const llm = await getLlm()
    if (llm) {
      this.setState({ phase: 'translating', source, partial: '' })
      try {
        const translator = new LlmTranslator(llm)
        let acc = ''
        for await (const delta of translator.translateStream({
          text: source,
          targetLang: target,
          mode: 'speak',
          context: this.store.promptContext(),
          styleExamples: this.store.styleExamples().map((p) => ({ source: p.ja, target: p.en }))
        })) {
          if (this.phaseNow() !== 'translating') return // barge-inされた
          acc += delta
          this.setState({ phase: 'translating', source, partial: acc })
        }
        translated = acc.trim() || source
      } catch {
        // 翻訳失敗時は原文読み上げにフォールバック
      }
    }
    if (this.phaseNow() === 'idle') return
    await this.speakText(translated, source)
  }

  /** SpeakバーのEnter/Copilotクリックからの直接発話 */
  async commitText(text: string): Promise<void> {
    if (this.state.phase === 'recording' || this.state.phase === 'live') return
    this.cancel()
    await this.speakText(text.trim(), '')
  }

  private async speakText(text: string, source: string): Promise<void> {
    if (!text) {
      this.setState({ phase: 'idle' })
      return
    }
    this.setState({ phase: 'speaking', text })
    try {
      this.tts = createTts(loadSettings())
      const wav = await this.tts.synthesize(text, { lang: this.targetLang() })
      if (this.phaseNow() !== 'speaking') return // barge-in等で破棄済み
      if (wav.length === 0) {
        // SayTtsのcancel等は空WAVを返す。TTS_AUDIO未送出だとrendererのplayback-doneが
        // 永遠に来ず、speaking固着→Listen相手ch停止の事故になる(R10)
        this.setState({ phase: 'idle' })
        return
      }
      const durationMs = wavDurationMs(wav)
      if (durationMs !== undefined) this.armPhaseWatchdog('speaking', durationMs)
      this.win()?.webContents.send(IPC.M2R.TTS_AUDIO, toArrayBuffer(wav))
      // 自分の発話も会話ログ・議事録へ記録する
      this.onSpoken?.(source || text, text)
      // スタイル学習データとして蓄積(録音経由のみ)
      if (source) {
        this.store.addStylePair({ ja: source, en: text, editedByUser: false, at: Date.now() })
      }
    } catch {
      this.setState({ phase: 'idle' })
    }
  }

  /** rendererの再生終了通知 */
  onPlaybackDone(): void {
    if (this.state.phase === 'speaking') this.setState({ phase: 'idle' })
  }

  cancel(): void {
    this.liveStartGeneration += 1
    this.clearLiveReconnect()
    this.tts?.cancel()
    this.tts = null
    this.rtPending = []
    const wasLive = this.phaseNow() === 'live'
    const rt = this.rt
    if (rt) {
      this.rt = null
      rt.close()
      this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
    } else if (wasLive) {
      this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
    }
    void this.stt?.close()
    this.stt = null
    const finalWaiter = this.finalWaiter
    this.finalWaiter = null
    finalWaiter?.()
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

  /** S11-3: Listen中の言語変更を稼働中のRealtime通訳セッションの出力言語へ即時反映する */
  onLangsChanged(): void {
    this.rt?.setTargetLang(this.targetLang())
  }

  /** S8-11: 保存された区切り待ちを稼働中のliveセッションへ即時反映する。 */
  onSettingsChanged(): void {
    if (this.phaseNow() !== 'live') return
    this.liveGate = this.createLiveGate()
  }

  private createLiveGate(): SilenceGate {
    const settings = loadSettings()
    return new SilenceGate({
      holdMs: settings.liveHoldSec * 1000,
      releaseSilenceMs: config.speak.live.releaseSilenceMs,
      minEnergyThreshold: config.speak.live.minEnergyThreshold,
      peakRatio: config.speak.live.peakRatio,
      bypassAfterMs: config.speak.live.bypassAfterMs,
      frameMs: PCM_FRAME_MS
    })
  }

  private joinedText(): string {
    return [...this.parts, this.partial].filter(Boolean).join(' ')
  }

  private sendRealtimeAudio(buf: ArrayBuffer): boolean {
    const win = this.win()
    if (!win) return false
    win.webContents.send(IPC.M2R.SPEAK_AUDIO_CHUNK, buf)
    this.flowRendererChunksOut += 1
    return true
  }

  /** S14: rendererからのworklet投入カウンタ報告(累計値) */
  reportWorkletPushed(workletPushed: number, underruns = 0, rebuffers = 0): void {
    if (Number.isFinite(workletPushed)) this.flowWorkletPushed = workletPushed
    if (Number.isFinite(underruns)) this.flowUnderruns = underruns
    if (Number.isFinite(rebuffers)) this.flowRebuffers = rebuffers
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
    bh16Gaps: number
    micGaps: number
  } {
    return {
      micFramesIn: this.flowMicFramesIn,
      gateFramesOut: this.flowGateFramesOut,
      rtAudioBytes: this.rtAudioBytes,
      rendererChunksOut: this.flowRendererChunksOut,
      workletPushed: this.flowWorkletPushed,
      underruns: this.flowUnderruns,
      rebuffers: this.flowRebuffers,
      bh16Gaps: this.outGap.gaps,
      micGaps: this.micGap.gaps
    }
  }

  /** S14-4: 送出信号(BH16)の常駐監視を開始し、発話中の穴を検出→原因を自動診断して通知する */
  private startOutputSignalWatch(): void {
    this.stopOutputSignalWatch()
    this.outGap.reset()
    this.micGap.reset()
    this.lastMicGapAt = 0
    this.underrunsAtLastGap = this.flowUnderruns
    void startSignalMonitor(
      'BlackHole 16ch',
      (atMs, rms) => this.onOutputSignalSample(atMs, rms),
      (message) => console.warn(`[signal-monitor] ${message}`)
    ).then((handle) => {
      // 起動待ちの間にliveが終わっていたら即畳む
      if (this.phaseNow() !== 'live') handle.stop()
      else this.signalMonitor = handle
    })
  }

  private stopOutputSignalWatch(): void {
    this.signalMonitor?.stop()
    this.signalMonitor = null
  }

  private onOutputSignalSample(atMs: number, rms: number): void {
    const ev = this.outGap.observe(atMs, rms)
    if (ev?.type !== 'gap') return
    const micGapRecently = atMs - this.lastMicGapAt < 1500
    const underrunsIncreased = this.flowUnderruns > this.underrunsAtLastGap
    this.underrunsAtLastGap = this.flowUnderruns
    const cause = diagnoseOutputGap(micGapRecently, underrunsIncreased)
    // 最初の3件は即時、以後は10件ごとに通知(会議を警告で埋めない)
    if (this.outGap.gaps <= 3 || this.outGap.gaps % 10 === 0) {
      this.onMessage?.(
        `⚠ 送出音声に${ev.gapMs}msの途切れ(累計${this.outGap.gaps}件): ${GAP_CAUSE_LABEL[cause]}`
      )
    }
  }

  /** S14-2: 2秒ごとに流量スナップショットを監視し、停滞issueへ対処する */
  private startFlowWatch(): void {
    this.stopFlowWatch()
    this.flowMonitor.reset()
    this.liveGateForcedOpen = false
    this.flowTimer = setInterval(() => {
      const phase = this.phaseNow()
      if (phase !== 'recording' && phase !== 'live') return
      const issues = this.flowMonitor.observe({
        atMs: Date.now(),
        micFramesIn: this.flowMicFramesIn,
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
    switch (issue) {
      case 'mic-stalled':
        this.onMessage?.('⚠ マイク入力が届いていません(デバイス接続・マイク権限をご確認ください)')
        break
      case 'gate-blocked':
        if (phase !== 'live') return
        this.liveGateForcedOpen = true
        this.onMessage?.('⚠ 区切り待ちが音声を堰き止めていたため自動バイパスしました')
        break
      case 'playback-stalled':
        // S8-9: 逐次通訳のrecording中は意図したバッファリングなので対象外
        if (phase !== 'live') return
        this.onMessage?.('⚠ 再生経路が詰まっています(自動復旧を試みます)')
        this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
        break
    }
  }

  private setState(s: SpeakState): void {
    const previousPhase = this.state.phase
    this.state = s
    if (s.phase === 'idle') this.clearLiveReconnect()
    if (s.phase !== 'live') this.stopLiveContextRefresh()
    // S14: 通訳入力区間(recording/live)の開始で流量監視を張り、idleで畳む
    if ((s.phase === 'recording' || s.phase === 'live') && s.phase !== previousPhase) {
      this.startFlowWatch()
    }
    if (s.phase === 'idle') this.stopFlowWatch()
    if (s.phase === 'idle') this.stopOutputSignalWatch()
    if (s.phase === 'idle' || s.phase !== previousPhase) this.armPhaseWatchdog(s.phase)
    if (s.phase === 'idle' && this.virtualMicHealthCheck) {
      clearTimeout(this.virtualMicHealthCheck)
      this.virtualMicHealthCheck = null
    }
    // S6-8: idle復帰で必ず既定入力を実マイクへ戻す(barge-in・ウォッチドッグ経由でも漏れない)
    if (s.phase === 'idle' && previousPhase !== 'idle') this.exitInterpreterRoute()
    this.win()?.webContents.send(IPC.M2R.SPEAK_STATE, s)
    this.onPhase?.(s.phase)
  }

  /** R11-2(v3): 開始直後の会議アプリがBH16を実際に読んでいるかを1回だけ確認する */
  private armVirtualMicHealthCheck(): void {
    if (this.virtualMicHealthCheck) clearTimeout(this.virtualMicHealthCheck)
    this.virtualMicHealthCheck = setTimeout(() => {
      this.virtualMicHealthCheck = null
      void this.checkVirtualMicHealth()
    }, 1_500)
  }

  private async checkVirtualMicHealth(): Promise<void> {
    try {
      if (!this.isInterpreterActive()) return
      const inUse = await isVirtualMicInUse()
      if (!inUse && this.isInterpreterActive()) {
        this.onMessage?.(
          '⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)'
        )
      }
    } catch {
      // 経路ヘルス確認の失敗で通訳動作を止めない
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
    this.clearLiveReconnect()
    this.tts?.cancel()
    this.tts = null
    this.rtPending = []
    const rt = this.rt
    this.rt = null
    rt?.close()
    void this.stt?.close()
    this.stt = null
    const finalWaiter = this.finalWaiter
    this.finalWaiter = null
    finalWaiter?.()
    this.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
    this.setState({ phase: 'idle' })
    this.onMessage?.('通訳モードを自動復帰しました(タイムアウト)')
  }
}
