import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { sendToWindow } from '../ipcSend'
import type { Lang, ProcessingMode, SpeakState } from '@shared/types'
import type { SpeakPhase } from '@shared/speakMachine'
import { config } from '../config'
import {
  RealtimeTranslateSession,
  type RealtimeCallbacks,
  type RealtimeTranslationFactory,
  type RealtimeTranslationSession
} from '../pipeline/translate/realtimeSpeech'
import {
  createSimulInterpreter,
  type LiveEngineKind,
  type LiveInterpreterSession
} from '../pipeline/simul'
import type { Llm } from '../pipeline/llm'
import type { VoiceAgent } from './voiceAgent'
import { createVoiceAgent } from '../helperProcesses'
import { TranscriptAgent, type SpeakTranscriptDraft } from './transcriptAgent'
import { getOpenAiApiKey } from '../credentials'

/** コーディネータ(src/main/speak.ts)から注入する横断機能。 */
export interface LiveInterpreterDeps {
  /**
   * S-A3/AP-114: live を続けられない(マイク取り込みの再起動枯渇・再接続の枯渇)。
   * 所有者は意図を OFF にして live を止め、既定入力を復元する。message は利用者への1文
   */
  onLiveLost?(reason: string, message: string): void
  win(): BrowserWindow | null
  phaseNow(): SpeakPhase
  /** Realtimeセッションは逐次レーンと共有の単一スロット(コーディネータ保有) */
  getRt(): RealtimeTranslationSession | null
  setRt(rt: RealtimeTranslationSession | null): void
  /** R12/R13: プロファイル+当会議ローリング文脈(コーディネータで合成) */
  buildContext(): string
  realtimeFactory?: RealtimeTranslationFactory
  sourceLang(): Lang
  targetLang(): Lang
  /** S9-5: 受信翻訳音声の累計バイト数(コーディネータの公開カウンタ)へ加算 */
  addRtAudioBytes(byteLength: number): void
  /** rtLastEventAt = Date.now()(finishRealtimeのドレイン判定と共有) */
  noteRtEvent(): void
  /** S17-2: audio-feedからRealtimeへ送った480サンプルチャンク数 */
  noteInputChunk(): void
  onInputLevel?(rms: number): void
  sendRealtimeAudio(buf: ArrayBuffer): boolean
  /** S33-4b: ストリーム再生の終了(旧SPEAK_AUDIO_DONE)。連続失敗時の破棄はabort=true */
  endStreamPlayback(abort: boolean): void
  setState(s: SpeakState): void
  onMessage?(message: string): void
  /** S17-5: S-Tのpartial/finalをListenと同じsegment経路へ流す。 */
  onTranscript?(draft: SpeakTranscriptDraft): void
}

/**
 * S8-10: 同時通訳(live)セッションのライフサイクル。
 * セッション生成・エラー時の自動再接続(最大3連続失敗)・文脈の定期再注入(R12/R14)・
 * native VoiceAgentのライフサイクルを持つ。フェーズ状態機械・経路切替・流量監視は
 * コーディネータ側の横断関心事であり、ここからはdeps経由で触る。
 */
export class LiveInterpreter {
  private failures = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  // R12/R14: live中に会話が進んだら圧縮文脈をセッションへ再注入する
  private contextTimer: ReturnType<typeof setInterval> | null = null
  private lastContext = ''
  private deviceName = ''
  /** live表示用の出力transcript末尾(直近200文字) */
  private spokenTail = ''
  /** S18-1: live開始から送出した24kHz PCM16音声の累計バイト数(再接続をまたいで単調増加) */
  private audioBytesSent = 0
  /** S18-1: live開始ごとに0へ戻すdeltaマーカー連番 */
  private markerId = 0
  /** S9-6拡張v3: 入力書き起こし末尾(直近200文字。/stateのspeakText.source用) */
  private sourceTail = ''
  /** S16: エンジン選択。realtime=既存経路(rtスロット) / simul=自前パイプライン */
  private engine: LiveEngineKind = 'realtime'
  private llm: Llm | null = null
  private processingMode: ProcessingMode = 'cloud'
  private simul: LiveInterpreterSession | null = null
  private readonly voiceAgent: VoiceAgent
  private readonly transcriptAgent: TranscriptAgent

  constructor(private readonly deps: LiveInterpreterDeps) {
    // S33-2: live区間のマイク取込ヘルパーは単一マネージャから取得(will-quit安全網つき)
    this.voiceAgent = createVoiceAgent('live', {
      inputGain: 1,
      // 旧mainゲートと同じconfig値(int16 RMS)をヘルパーのfloatスケールへ変換する。
      inputGate: config.speak.live.inputGate.thresholdRms / 32_768,
      voiceProcessing: config.speak.live.voiceProcessing,
      onChunkSent: () => this.deps.noteInputChunk(),
      onInputLevel: (rms) => this.deps.onInputLevel?.(rms),
      onError: (message) => this.deps.onMessage?.(`同時通訳マイク: ${message}`),
      onInputLost: () => this.reportLiveLost(
        'live-input-lost',
        '⚠ 同時通訳のマイク取り込みを再開できないため、同時通訳を停止しました(いまは生声が相手に届いています)'
      )
    })
    this.transcriptAgent = new TranscriptAgent({
      onTranscript: (draft) => this.deps.onTranscript?.(draft)
    })
  }

  /** startLive冒頭のレーン状態リセット(旧startLiveのフィールド初期化群と同順) */
  prepare(
    deviceName: string,
    engine: LiveEngineKind = 'realtime',
    llm: Llm | null = null,
    processingMode: ProcessingMode = 'cloud'
  ): void {
    this.deviceName = deviceName
    this.engine = engine
    this.llm = llm
    this.processingMode = processingMode
    this.clearReconnect()
    this.failures = 0
    this.spokenTail = ''
    this.audioBytesSent = 0
    this.markerId = 0
    this.sourceTail = ''
    this.transcriptAgent.reset(`st-me-${Date.now()}`)
  }

  /**
   * S18-1: playback-stalled自動復旧(SPEAK_AUDIO_DONE)でrenderer側プレイヤーが作り直され
   * 再生位置が0へ戻るため、送出バイトの基準も0へ揃える(markerIdは連番のまま=React key衝突回避)。
   * rendererは同じ契機で保持マーカーを破棄する
   */
  resetPlaybackProgress(): void {
    this.audioBytesSent = 0
  }

  /** S9-6拡張v3: live中の内部テキスト(/stateのspeakText用。phase=liveのときコーディネータが参照) */
  textsNow(): { source: string; spoken: string } {
    return { source: this.sourceTail, spoken: this.spokenTail }
  }

  /** S16: 現在のエンジン(E2E /stateとUI表示用) */
  engineNow(): LiveEngineKind {
    return this.engine
  }

  /** S17-2: native feedとliveエンジンを1つの所有単位として破棄する。 */
  closeSession(): void {
    this.transcriptAgent.flush()
    this.simul = null
    this.voiceAgent.stop()
  }

  /** S11-3: 言語のライブ切替をsimulセッションへも反映(realtimeはコーディネータのrt経由) */
  setTargetLang(lang: Lang): void {
    this.simul?.setTargetLang(lang)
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

  /** S16: 自前SimulEngine(Apple SpeechAnalyzer→逐語コミットLLM→ストリーミングTTS)のセッション。 */
  private createSimulSession(): void {
    this.lastContext = this.deps.buildContext()
    let session: LiveInterpreterSession
    session = createSimulInterpreter(
      { llm: this.llm, processingMode: this.processingMode },
      // S8-15改: 声の設定項目は廃止(realtimeはAPI制約で声固定不可、simulはconfig既定voice)
      { sourceLang: this.deps.sourceLang(), targetLang: this.deps.targetLang(), context: this.lastContext },
      {
        onEvent: (ev) => {
          // S20-17(c): E2E失敗調査用(simulの無音はここでしか観測できない)
          if (process.env.JIDO_E2E === '1' && ev.kind !== 'inputTranscript') {
            console.log(
              `[dbg] simul ev=${ev.kind}` +
                (ev.kind === 'error' ? ` fatal=${ev.fatal} msg=${ev.message}` : '') +
                (ev.kind === 'audio' ? ` bytes=${ev.pcm.byteLength}` : '')
            )
          }
          if (this.simul !== session || this.deps.phaseNow() !== 'live') return
          if (ev.kind === 'error') {
            this.onSimulError(session, ev.message, ev.fatal)
            return
          }
          this.failures = 0
          this.deps.noteRtEvent()
          switch (ev.kind) {
            case 'audio': {
              this.audioBytesSent += ev.pcm.byteLength
              this.deps.addRtAudioBytes(ev.pcm.byteLength)
              const buf = new ArrayBuffer(ev.pcm.byteLength)
              new Uint8Array(buf).set(ev.pcm)
              this.deps.sendRealtimeAudio(buf)
              break
            }
            case 'outputTranscript':
              sendToWindow(this.deps.win(), IPC.M2R.SPEAK_AUDIO_MARKER, {
                id: this.markerId++,
                text: ev.delta,
                endByteOffset: this.audioBytesSent
              })
              this.spokenTail = (this.spokenTail + ev.delta).slice(-200)
              this.transcriptAgent.push('spoken', ev.delta)
              this.deps.setState({ phase: 'live', text: this.spokenTail })
              break
            case 'inputTranscript':
              this.sourceTail = (this.sourceTail + ev.delta).slice(-200)
              this.transcriptAgent.push('source', ev.delta)
              break
          }
        }
      }
    )
    this.simul = session
    this.voiceAgent.start(this.deviceName, {
      sendAudio24: (frame24) => session.sendAudio(downsample24To16(frame24)),
      close: () => session.close()
    })
  }

  /**
   * S16: simulの障害処理。fatal(LLM/TTS/STT連続3失敗)は**片道でrealtimeへ縮退**
   * (OpenAIキーがある場合)。縮退できなければ通常の連続失敗として扱いidleへ倒す。
   *
   * S16-7: 非fatal(単発)エラーではセッションを破棄しない。SimulSession配下は
   * 自己回復する設計(translatorのdirty追走・STT schedulerの継続)であり、ここで
   * 破棄するとVoiceAgent=マイク供給ごと止まり、2秒reconnect+STT暖機の間の発話が
   * 全損する(実地2026-08-11: S-Tソース約4.7秒欠落の根因)。
   */
  private onSimulError(session: LiveInterpreterSession, message: string, fatal: boolean): void {
    if (this.simul !== session || this.deps.phaseNow() !== 'live') return
    if (!fatal) {
      console.log(`[live] simul単発エラー(セッション継続): ${message}`)
      return
    }
    this.simul = null
    this.voiceAgent.stop()
    // S16-7: 旧セッションの書きかけセグメントを確定してから作り直す。放置すると
    // 次セッションのspokenが旧セグメントへ投機ペアリングされ訳ずれになる
    this.transcriptAgent.flush()
    if (getOpenAiApiKey()) {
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
    let session: RealtimeTranslationSession
    const callbacks: RealtimeCallbacks = {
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
            this.audioBytesSent += ev.pcm.byteLength
            this.deps.addRtAudioBytes(ev.pcm.byteLength)
            const buf = new ArrayBuffer(ev.pcm.byteLength)
            new Uint8Array(buf).set(ev.pcm)
            this.deps.sendRealtimeAudio(buf)
            break
          }
          case 'outputTranscript':
            sendToWindow(this.deps.win(), IPC.M2R.SPEAK_AUDIO_MARKER, {
              id: this.markerId++,
              text: ev.delta,
              endByteOffset: this.audioBytesSent
            })
            this.spokenTail = (this.spokenTail + ev.delta).slice(-200)
            this.transcriptAgent.push('spoken', ev.delta)
            this.deps.setState({ phase: 'live', text: this.spokenTail })
            break
          case 'inputTranscript':
            this.sourceTail = (this.sourceTail + ev.delta).slice(-200)
            this.transcriptAgent.push('source', ev.delta)
            break
        }
      }
    }
    session = this.deps.realtimeFactory
      ? this.deps.realtimeFactory(this.deps.targetLang(), callbacks, rtOpts)
      : new RealtimeTranslateSession(getOpenAiApiKey() ?? '', this.deps.targetLang(), callbacks, rtOpts)
    this.deps.setRt(session)
    this.voiceAgent.start(this.deviceName, session)
  }

  private reconnectAfterError(session: RealtimeTranslationSession, message: string): void {
    if (this.deps.getRt() !== session || this.deps.phaseNow() !== 'live') return
    this.deps.setRt(null)
    this.voiceAgent.stop()
    // S16-7: 再接続境界でも書きかけセグメントを確定する(simul側と同じ訳ずれ防止)
    this.transcriptAgent.flush()
    this.recordFailure(message)
  }

  private recordFailure(message: string): void {
    this.failures += 1
    if (this.failures >= 3) {
      this.clearReconnect()
      this.deps.endStreamPlayback(true)
      this.reportLiveLost('live-reconnect-exhausted', `同時通訳の再接続に3回連続で失敗しました: ${message}`)
      return
    }

    // S52-3: 再接続エピソードの初回だけ通知する。再接続窓(audio-feed再spawn+WS確立で
    // 2.5秒以上)の発話は全損するため、無通知だと本人も相手も欠落を検知できない
    // (live.ts:S16-7と同型の実地事故)。セッションが正常イベントを返すとfailuresが0へ
    // 戻り=エピソード終了、次の切断でまた1回通知される。連続失敗では連打しない
    if (this.failures === 1) {
      this.deps.onMessage?.(
        '同時通訳の接続が切れました。再接続しています(この間の発話は通訳されません)'
      )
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

  /** live を続けられない: 所有者(SpeakController)の共通停止へ渡す。未配線なら idle へ落とす */
  private reportLiveLost(reason: string, message: string): void {
    if (this.deps.onLiveLost) {
      this.deps.onLiveLost(reason, message)
      return
    }
    this.deps.onMessage?.(message)
    this.deps.setState({ phase: 'idle' })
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

/** 480 samples @ 24 kHz is exactly 320 samples @ 16 kHz. Simul keeps its 16 kHz contract. */
function downsample24To16(frame: ArrayBuffer): ArrayBuffer {
  const input = new Int16Array(frame)
  const output = new Int16Array(Math.floor((input.length * 2) / 3))
  for (let i = 0; i < output.length; i++) {
    const position = i * 1.5
    const left = Math.floor(position)
    const right = Math.min(left + 1, input.length - 1)
    const fraction = position - left
    output[i] = Math.round(input[left] + (input[right] - input[left]) * fraction)
  }
  return output.buffer as ArrayBuffer
}
