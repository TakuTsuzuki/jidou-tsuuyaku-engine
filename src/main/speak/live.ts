import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { Lang, SpeakState } from '@shared/types'
import type { SpeakPhase } from '@shared/speakMachine'
import { InputGate } from '@shared/inputGate'
import { PCM_FRAME_MS } from '@shared/pcm'
import { config } from '../config'
import { loadSettings } from '../settings'
import { RealtimeTranslateSession } from '../pipeline/translate/realtimeSpeech'
import {
  createLiveInterpreter,
  type LiveEngineKind,
  type LiveInterpreterSession
} from '../pipeline/simul'
import type { Llm } from '../pipeline/llm'

/** コーディネータ(src/main/speak.ts)から注入する横断機能。 */
export interface LiveInterpreterDeps {
  win(): BrowserWindow | null
  phaseNow(): SpeakPhase
  /** Realtimeセッションは逐次レーンと共有の単一スロット(コーディネータ保有) */
  getRt(): RealtimeTranslateSession | null
  setRt(rt: RealtimeTranslateSession | null): void
  /** R12/R13: プロファイル+当会議ローリング文脈(コーディネータで合成) */
  buildContext(): string
  targetLang(): Lang
  /** S9-5: 受信翻訳音声の累計バイト数(コーディネータの公開カウンタ)へ加算 */
  addRtAudioBytes(byteLength: number): void
  /** rtLastEventAt = Date.now()(finishRealtimeのドレイン判定と共有) */
  noteRtEvent(): void
  sendRealtimeAudio(buf: ArrayBuffer): boolean
  setState(s: SpeakState): void
  onMessage?(message: string): void
  /** S9-6拡張v3: live中の内部テキスト観測(source=入力書き起こし/spoken=送出訳)。JIDO_DEBUG用 */
  onDebugText?(kind: 'source' | 'spoken', text: string): void
}

/**
 * S8-10: 同時通訳(live)セッションのライフサイクル。
 * セッション生成・エラー時の自動再接続(最大3連続失敗)・文脈の定期再注入(R12/R14)・
 * 区切り待ちゲート(S8-11/S14-2)を持つ。フェーズ状態機械・経路切替・流量監視は
 * コーディネータ側の横断関心事であり、ここからはdeps経由で触る。
 */
export class LiveInterpreter {
  private failures = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  // R12/R14: live中に会話が進んだら圧縮文脈をセッションへ再注入する
  private contextTimer: ReturnType<typeof setInterval> | null = null
  private lastContext = ''
  private gate: InputGate | null = null
  /** live表示用の出力transcript末尾(直近200文字) */
  private spokenTail = ''
  /** S9-6拡張v3: 入力書き起こし末尾(直近200文字。/stateのspeakText.source用) */
  private sourceTail = ''
  /** S16: エンジン選択。realtime=既存経路(rtスロット) / simul=自前パイプライン */
  private engine: LiveEngineKind = 'realtime'
  private llm: Llm | null = null
  private simul: LiveInterpreterSession | null = null

  constructor(private readonly deps: LiveInterpreterDeps) {}

  /** startLive冒頭のレーン状態リセット(旧startLiveのフィールド初期化群と同順) */
  prepare(engine: LiveEngineKind = 'realtime', llm: Llm | null = null): void {
    this.engine = engine
    this.llm = llm
    this.clearReconnect()
    this.failures = 0
    this.spokenTail = ''
    this.sourceTail = ''
    this.gate = new InputGate(config.speak.live.inputGate)
  }

  /** S9-6拡張v3: live中の内部テキスト(/stateのspeakText用。phase=liveのときコーディネータが参照) */
  textsNow(): { source: string; spoken: string } {
    return { source: this.sourceTail, spoken: this.spokenTail }
  }

  /** S16: 現在のエンジン(E2E /stateとUI表示用) */
  engineNow(): LiveEngineKind {
    return this.engine
  }

  /** S16: simulセッションの破棄(stopLive/cancel/タイムアウト復帰から) */
  closeSimul(): void {
    const session = this.simul
    this.simul = null
    session?.close()
  }

  /** S11-3: 言語のライブ切替をsimulセッションへも反映(realtimeはコーディネータのrt経由) */
  setTargetLang(lang: Lang): void {
    this.simul?.setTargetLang(lang)
  }

  /**
   * S7-19/S8-16(v8): live中のマイクフレームのエンジンへの送出。
   * simul=16kを素通し(区切りはcommitPolicy+whisper VADが担う)、
   * realtime=24kをInputGate(閉時ゼロ置換=時間軸維持、既定は無効)経由で直送。
   */
  sendFrame(frame16: ArrayBuffer, frame24: ArrayBuffer, onSent: () => void): void {
    if (this.simul) {
      this.simul.sendAudio(frame16)
      onSent()
      return
    }
    const rt = this.deps.getRt()
    if (!rt) return
    const gate = this.gate ?? new InputGate(config.speak.live.inputGate)
    this.gate = gate
    const gated = gate.process(new Int16Array(frame24), PCM_FRAME_MS)
    rt.sendAudio24(gated.buffer as ArrayBuffer)
    onSent()
  }

  /** stopLive用: 保留中の再接続と連続失敗カウンタを畳む */
  resetFailures(): void {
    this.failures = 0
  }

  createSession(): void {
    if (this.engine === 'simul') {
      this.createSimulSession()
      return
    }
    this.createRealtimeSession()
  }

  /** S16: 自前SimulEngine(whisper→逐語コミットLLM→ストリーミングTTS)のセッション。 */
  private createSimulSession(): void {
    this.lastContext = this.deps.buildContext()
    let session: LiveInterpreterSession
    session = createLiveInterpreter(
      'simul',
      { llm: this.llm },
      { targetLang: this.deps.targetLang(), context: this.lastContext, voice: loadSettings().interpreterVoice },
      {
        onEvent: (ev) => {
          if (this.simul !== session || this.deps.phaseNow() !== 'live') return
          if (ev.kind === 'error') {
            this.onSimulError(session, ev.message, ev.fatal)
            return
          }
          this.failures = 0
          this.deps.noteRtEvent()
          switch (ev.kind) {
            case 'audio': {
              this.deps.addRtAudioBytes(ev.pcm.byteLength)
              const buf = new ArrayBuffer(ev.pcm.byteLength)
              new Uint8Array(buf).set(ev.pcm)
              this.deps.sendRealtimeAudio(buf)
              break
            }
            case 'outputTranscript':
              this.spokenTail = (this.spokenTail + ev.delta).slice(-200)
              this.deps.onDebugText?.('spoken', ev.delta)
              this.deps.setState({ phase: 'live', text: this.spokenTail })
              break
            case 'inputTranscript':
              this.sourceTail = (this.sourceTail + ev.delta).slice(-200)
              this.deps.onDebugText?.('source', ev.delta)
              break
          }
        }
      }
    )
    this.simul = session
  }

  /**
   * S16: simulの障害処理。fatal(LLM/TTS/STT連続3失敗)は**片道でrealtimeへ縮退**
   * (OpenAIキーがある場合)。縮退できなければ通常の連続失敗として扱いidleへ倒す。
   */
  private onSimulError(session: LiveInterpreterSession, message: string, fatal: boolean): void {
    if (this.simul !== session || this.deps.phaseNow() !== 'live') return
    this.simul = null
    session.close()
    if (fatal && process.env.OPENAI_API_KEY) {
      this.engine = 'realtime'
      this.deps.onMessage?.(`⚠ 自前同時通訳が続行不能のため標準エンジンへ切り替えました: ${message}`)
      try {
        this.createRealtimeSession()
        return
      } catch (err) {
        message = (err as Error).message
      }
    }
    this.recordFailure(message)
  }

  private createRealtimeSession(): void {
    this.lastContext = this.deps.buildContext()
    // S8-15: translationsエンドポイントはvoice非対応(実APIプローブで3形状拒否を確認)。
    // realtimeレーンの声の不統一はAPI制約。声の固定はsimulエンジンでのみ可能
    const rtOpts = { context: this.lastContext }
    let session: RealtimeTranslateSession
    session = new RealtimeTranslateSession(process.env.OPENAI_API_KEY ?? '', this.deps.targetLang(), {
      onEvent: (ev) => {
        if (this.deps.getRt() !== session || this.deps.phaseNow() !== 'live') return
        if (ev.kind === 'error') {
          this.reconnectAfterError(session, ev.message)
          return
        }

        this.failures = 0
        this.deps.noteRtEvent()
        switch (ev.kind) {
          case 'audio': {
            this.deps.addRtAudioBytes(ev.pcm.byteLength)
            const buf = new ArrayBuffer(ev.pcm.byteLength)
            new Uint8Array(buf).set(ev.pcm)
            this.deps.sendRealtimeAudio(buf)
            break
          }
          case 'outputTranscript':
            this.spokenTail = (this.spokenTail + ev.delta).slice(-200)
            this.deps.onDebugText?.('spoken', ev.delta)
            this.deps.setState({ phase: 'live', text: this.spokenTail })
            break
          case 'inputTranscript':
            this.sourceTail = (this.sourceTail + ev.delta).slice(-200)
            this.deps.onDebugText?.('source', ev.delta)
            break
        }
      }
    }, rtOpts)
    this.deps.setRt(session)
  }

  private reconnectAfterError(session: RealtimeTranslateSession, message: string): void {
    if (this.deps.getRt() !== session || this.deps.phaseNow() !== 'live') return
    this.deps.setRt(null)
    session.close()
    this.recordFailure(message)
  }

  private recordFailure(message: string): void {
    this.failures += 1
    if (this.failures >= 3) {
      this.clearReconnect()
      this.deps.win()?.webContents.send(IPC.M2R.SPEAK_AUDIO_DONE, { abort: true })
      this.deps.onMessage?.(`同時通訳の再接続に3回連続で失敗しました: ${message}`)
      this.deps.setState({ phase: 'idle' })
      return
    }

    this.clearReconnect()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.deps.phaseNow() !== 'live' || this.deps.getRt() || this.simul) return
      try {
        this.createSession()
      } catch (err) {
        // 同期的な再生成失敗もWS errorと同じ連続失敗として扱う。
        this.recordFailure((err as Error).message)
      }
    }, 2_000)
  }

  clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  /**
   * R12/R14: live中、会話の進行(ContextStoreの更新)を定期的に検出して
   * 稼働中セッションのinstructionsへ再注入する。変化がなければ送らない。
   */
  startContextRefresh(): void {
    this.stopContextRefresh()
    this.contextTimer = setInterval(() => {
      // S16: simulはupdateContextが次のLLMリクエストへ実際に反映される(realtimeはS8-6v2でno-op)
      const target = this.simul ?? this.deps.getRt()
      if (this.deps.phaseNow() !== 'live' || !target) return
      const context = this.deps.buildContext()
      if (context === this.lastContext) return
      this.lastContext = context
      target.updateContext(context)
    }, config.speak.realtime.contextRefreshMs)
  }

  stopContextRefresh(): void {
    if (this.contextTimer) clearInterval(this.contextTimer)
    this.contextTimer = null
  }

}
