import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { sendToWindow } from '../ipcSend'
import type { Lang, ListenOptions, RefusedTranslationGuard, SpeakState } from '@shared/types'
import type { SpeakPhase } from '@shared/speakMachine'
import { acceptInterpreterUtterance, holdRealtimeAudio } from '@shared/micRouting'
import { toArrayBuffer } from '@shared/pcm'
import { takeCompleteSentences, type SpeakMarker } from '@shared/playbackPosition'
import { wavDurationMs } from '@shared/wav'
import { config } from '../config'
import {
  chooseSpeakLane,
  RealtimeTranslateSession,
  type RealtimeCallbacks,
  type RealtimeTranslationFactory,
  type RealtimeTranslationSession
} from '../pipeline/translate/realtimeSpeech'
import { createListenStt } from '../pipeline/stt'
import type { SttSession } from '../pipeline/stt/SttProvider'
import { LlmTranslator } from '../pipeline/translate/openai'
import { getMtLane } from '../helperProcesses'
import type { Translator } from '../pipeline/translate/Translator'
import { classifyTranslationFailure, type TranslationFailure } from '@shared/translationRetry'
import { looksLikeRefusal } from '@shared/llmOutput'
import { getLlm, getProcessingMode } from '../pipeline/llm'
import { createTts } from '../pipeline/tts'
import type { TtsProvider } from '../pipeline/tts/TtsProvider'
import type { ContextStore } from '../pipeline/context/ContextStore'
import { finalizeTranscriptPair } from './transcriptAgent'
import { getOpenAiApiKey } from '../credentials'
import { contentFreeDebugErrorClass } from '../debugPrivacy'
import type { UtteranceScope, UtteranceStage } from '../runtime/UtteranceScope'

/** コーディネータ(src/main/speak.ts)から注入する横断機能。 */
/** 通訳経路の入口の結果。superseded(新しい開始に追い越された)は guard=null */
export type InterpreterRouteEntry =
  | { readonly ready: true }
  | { readonly ready: false; readonly guard: RefusedTranslationGuard | null }

export interface ConsecutiveInterpreterDeps {
  win(): BrowserWindow | null
  getLangs(): ListenOptions
  store: ContextStore
  phaseNow(): SpeakPhase
  setState(s: SpeakState): void
  /** Realtimeセッションはliveレーンと共有の単一スロット(コーディネータ保有) */
  getRt(): RealtimeTranslationSession | null
  setRt(rt: RealtimeTranslationSession | null): void
  /** S9-5: 受信翻訳音声の累計バイト数(コーディネータの公開カウンタ) */
  rtAudioBytesNow(): number
  addRtAudioBytes(byteLength: number): void
  /** rtLastEventAt(finishRealtimeのドレイン判定でliveレーンと共有) */
  noteRtEvent(): void
  lastRtEventAt(): number
  sendRealtimeAudio(buf: ArrayBuffer): boolean
  /** S33-4b: TTSのネイティブ再生投入とS19 AI送出区間記録の一元化 */
  sendTtsAudio(buf: ArrayBuffer, durationMs?: number): boolean
  /**
   * S33-4b: ストリーム再生の終了(旧SPEAK_AUDIO_DONE)。abort=false=graceful drain
   * (排水完了はコーディネータのonPlaybackDone→idleで届く=R10)
   */
  endStreamPlayback(abort: boolean): void
  /** R12/R13: プロファイル+当会議ローリング文脈(コーディネータで合成) */
  buildContext(): string
  prepareMode(): Promise<boolean>
  relayAvailable(): boolean
  realtimeFactory?: RealtimeTranslationFactory
  targetLang(): Lang
  /** The controller admits the start before readiness or any provider await. */
  startToken(): AbortSignal
  startSuperseded(token: AbortSignal): boolean
  /** S-A1: 経路を準備できなければ理由(guard)を返す。逐次通訳はそれで断る(続行しない) */
  enterRoute(): Promise<InterpreterRouteEntry>
  exitRoute(): void
  armVirtualMicHealthCheck(): void
  /** speakingフェーズのウォッチドッグを既知TTS尺で張り直す(R10) */
  armSpeakingWatchdog(ttsDurationMs: number): void
  cancel(result?: 'cancelled' | 'failed'): void
  /** Mainから会議中または単独利用の発話scopeを取得する。 */
  admitUtterance(id: string): UtteranceScope | null
  onMessage?(message: string): void
  /** 発言ログ・議事録への記録。idはS4-6送達補正が同一セグメントを上書きするための鍵 */
  onSpoken?(id: string, source: string, spoken: string, translationFailure?: TranslationFailure): void
  /**
   * S4-6: 発話1件の送達追跡を開始する(再生決着時にコーディネータがログを補正する)。
   * markersはS15-2の文マーカー(ローカルTTSレーンは空=切り詰めせず注記のみ)
   */
  beginDelivery?(id: string, source: string, spoken: string, markers: SpeakMarker[]): void
  openDelivery?(id: string): void
}

/**
 * 逐次通訳レーン(idle→recording→translating/speaking→idle)。
 * realtimeレーン(S8: 音声→音声)とローカル段階パイプライン(Apple SpeechAnalyzer→LLM→TTS)の両方を持つ。
 * フェーズ状態機械・仮想マイク経路・ウォッチドッグ・流量監視はコーディネータの横断関心事で、
 * deps経由で触る(S8-9のholdRealtimeAudio分岐やドレインループの順序は旧実装と同一)。
 */
export class ConsecutiveInterpreter {
  private stt: SttSession | null = null
  private sttScope: UtteranceScope | null = null
  private tts: TtsProvider | null = null
  private parts: string[] = [] // 録音中に確定したテキスト断片
  private partial = ''
  private finalWaiter: (() => void) | null = null

  // S8: リアルタイム通訳レーン(OpenAIキー設定時)
  private rtSource = ''
  private rtSpoken = ''

  /** E2E操作モードの/state用内部テキスト観測。 */
  textsNow(): { source: string; spoken: string } {
    return { source: this.rtSource, spoken: this.rtSpoken }
  }
  private rtPending: ArrayBuffer[] = []
  /** ネイティブ再生へ実際に音声を投入したか(S8-5 v2のドレイン待ち判定) */
  private rtAudioSentToPlayer = false
  // S15-2/R22-3: 逐次通訳の文マーカー(再生位置ハイライト)
  private rtMarkerBuf = ''
  private rtMarkerSeq = 0
  /** マーカーのオフセットはストリーム相対(rtAudioBytesは累積のため開始値を控除) */
  private rtAudioBytesAtStart = 0
  // S4-6: 送達補正用。マーカーの控え+発話IDの採番+二重記録の防止
  private rtMarkers: SpeakMarker[] = []
  private rtEmitted = false
  private utterSeq = 0
  private rtDeliveryId = ''
  private scope: UtteranceScope | null = null

  constructor(private readonly deps: ConsecutiveInterpreterDeps) {}

  /** cancel/stop/resetのawaitより先に呼ぶ同期invalidate。 */
  invalidateCurrentUtterance(): void {
    const scope = this.scope
    if (!scope) return
    scope.cancel()
    if (this.scope === scope) this.scope = null
  }

  /** ネイティブ再生のidentity-guard済みterminal callbackから呼ぶ。 */
  finishPlayback(): void {
    this.invalidateCurrentUtterance()
  }

  private admit(): UtteranceScope | null {
    this.invalidateCurrentUtterance()
    const scope = this.deps.admitUtterance('consecutive')
    if (!scope) {
      this.deps.onMessage?.('会議セッションが有効でないため通訳を開始できません')
      // S4-7: 何も録っていない(開始できなかった)。収録後の失敗と区別する
      this.deps.setState({ phase: 'idle', terminal: { kind: 'not_started' } })
      return null
    }
    this.scope = scope
    return scope
  }

  private owns(scope: UtteranceScope): boolean {
    return this.scope === scope && scope.canCommit()
  }

  private commit<T>(scope: UtteranceScope, stage: UtteranceStage, value: T): boolean {
    return this.scope === scope && scope.commitStage(stage, value).ok
  }

  private finish(scope: UtteranceScope): void {
    if (this.scope !== scope) return
    scope.cancel()
    if (this.scope === scope) this.scope = null
  }

  /**
   * S-A1/S4-7(2026-09-29 決定): 通訳経路を準備できなかった開始は、収録・送話をせず理由つきで断る。
   * 続行すると生声が相手へ届き、訳音声は誰も読まない仮想マイクへ流れるのに「通訳中」に見える。
   * 同時通訳(S8-10)と同じく経路を確認できない状態で始めない。要求した経路は必ず戻す(S6-8)
   */
  private refuseForRoute(scope: UtteranceScope, guard: RefusedTranslationGuard | null): void {
    this.deps.exitRoute()
    this.deps.setState({ phase: 'idle', terminal: guard ? { kind: 'not_started', guard } : { kind: 'not_started' } })
    this.finish(scope)
  }

  private startWasSuperseded(scope: UtteranceScope, token: AbortSignal): boolean {
    if (!this.owns(scope)) return true
    if (!this.deps.startSuperseded(token)) return false
    this.finish(scope)
    return true
  }

  async startRecording(): Promise<void> {
    if (this.deps.phaseNow() !== 'idle') return
    const scope = this.admit()
    if (!scope) return
    const token = this.deps.startToken()
    this.parts = []
    this.partial = ''
    try {
      await this.deps.prepareMode()
      if (this.startWasSuperseded(scope, token)) return
      const route = await this.deps.enterRoute()
      if (this.startWasSuperseded(scope, token)) return
      if (!route.ready) return this.refuseForRoute(scope, route.guard)
      // S8-1: 検証済みOpenAI(S2-6)なら音声→音声のリアルタイム通訳、
      // それ以外(キー無し・無効・クレジット切れ)はローカル段階パイプライン
      const useRelay = this.deps.relayAvailable()
      const llm = useRelay ? null : await getLlm('speak')
      if (this.startWasSuperseded(scope, token)) return
      if (useRelay || chooseSpeakLane(!!llm && !llm.local) === 'realtime') {
        this.startRealtimeInterpreting(useRelay, scope)
        this.deps.armVirtualMicHealthCheck()
        return
      }
      // S62-1/CORE-1: 段階pipelineの逐次通訳STTも保存自分言語のApple(Listenと同じfactory)。通知はSpeakBarの経路へ
      const provider = createListenStt({
        notify: (m) => this.deps.onMessage?.(m)
      })
      this.sttScope = scope
      const stt = await provider.start({
        // Apple SpeechAnalyzerは保存された自分の言語で起動する。音声の回り込みはAEC/音声ルーティングで抑える。
        language: this.deps.getLangs().myLang,
        sampleRate: config.listen.stt.sampleRate,
        channel: 'my', // S1-9: 相手ch専用プロセスをブロックしない
        onEvent: (e) => {
          if (this.sttScope !== scope || !this.commit(scope, 'stt', e.isFinal ? 'final' : 'delta')) return
          if (process.env.JIDO_E2E === '1') {
            if (e.isFinal)
              console.log(
                `[dbg] seq stt final lang=${e.lang} myLang=${this.deps.getLangs().myLang} text="${e.text}"`
              )
          } else if (process.env.JIDO_DEBUG === '1' && e.isFinal) {
            console.log(`[dbg] seq stt final lang=${e.lang} chars=${[...e.text].length}`)
          }
          const accept = acceptInterpreterUtterance(e.lang, this.deps.getLangs().myLang)
          if (e.isFinal) {
            if (accept) this.parts.push(e.text)
            this.partial = ''
            this.finalWaiter?.() // 破棄した確定でも待機は解除する(タイムアウト防止)
          } else {
            this.partial = accept ? e.text : ''
          }
          // Terminal STT may arrive after commit closed microphone admission.
          if (this.deps.phaseNow() === 'recording') {
            this.deps.setState({ phase: 'recording', partial: this.joinedText() })
          }
        },
        onError: (err) => {
          // R10: 認識helperの異常終了等を握りつぶすと120秒ウォッチドッグまで無反応になる
          if (this.sttScope !== scope || !this.commit(scope, 'stt', 'error')) return
          this.deps.onMessage?.(`録音中のSTTエラー: ${err.message}`)
          this.deps.cancel('failed')
        }
      })
      if (this.startWasSuperseded(scope, token) || !this.commit(scope, 'capture', 'ready')) {
        void stt.close()
        return
      }
      this.stt = stt
      this.deps.setState({ phase: 'recording', partial: '' })
      this.deps.armVirtualMicHealthCheck()
    } catch (err) {
      if (!this.owns(scope)) return
      // enterInterpreterRoute済みのため、開始失敗時も既定入力を実マイクへ必ず復元する(S6-8)
      this.deps.exitRoute()
      this.deps.setState({ phase: 'idle', terminal: { kind: 'not_started' } })
      this.finish(scope)
      throw err
    }
  }

  /** recording中(ローカルレーン)のPTTマイクPCMフレーム */
  sendSttAudio(frame: ArrayBuffer): void {
    this.stt?.sendAudio(Buffer.from(frame))
  }

  /** cancel/recoverFromTimeout用: 再生中TTSの中断(旧実装と同順で呼ばれる) */
  cancelTts(): void {
    this.tts?.cancel()
    this.tts = null
  }

  /** cancel/recoverFromTimeout/startLive用: S8-9バッファの破棄 */
  clearPending(): void {
    this.rtPending = []
  }

  /** startLive用: liveレーン開始時のrtテキストリセット(旧実装のフィールド初期化を維持) */
  resetRealtimeText(): void {
    this.rtSource = ''
    this.rtSpoken = ''
  }

  /**
   * S4-6: barge-in等でfinishRealtimeへ到達せずに破棄される発話を、破棄前にログへ残す。
   * コーディネータのcancel()がテキストリセットより先に呼ぶ。
   * 旧実装はこの経路で記録ゼロ(=途中まで相手に流れた発話がログに存在しない)だった。
   * 音声を1バイトも投入していない場合は従来どおり記録しない(声になっていない)。
   */
  flushInterruptedUtterance(): void {
    if (this.rtEmitted || !this.rtAudioSentToPlayer) return
    const source = this.rtSource.trim()
    const spoken = this.rtSpoken.trim()
    if (!spoken) return
    const pair = finalizeTranscriptPair(source || spoken, spoken)
    if (!pair) return
    this.rtEmitted = true
    const id = this.rtDeliveryId
    this.deps.onSpoken?.(id, pair.source, pair.spoken || pair.source)
    this.deps.beginDelivery?.(id, pair.source, pair.spoken || pair.source, [...this.rtMarkers])
  }

  /** cancel/recoverFromTimeout用: STT送信停止の完了を待てる破棄barrier。 */
  async closeStt(): Promise<void> {
    const stt = this.stt
    this.stt = null
    this.sttScope = null
    await stt?.close()
  }

  /** cancel/recoverFromTimeout用: flush待ちの解除(タイムアウト防止) */
  releaseFinalWaiter(): void {
    const finalWaiter = this.finalWaiter
    this.finalWaiter = null
    finalWaiter?.()
  }

  /**
   * S8: 通訳モード開始(リアルタイムレーン)。
   * マイク音声をgpt-realtime-translateへストリームし、翻訳音声を仮想マイクへ順次送出する。
   * 入力言語は自動判定(EpiAgent同様)、出力言語は会議言語
   */
  private startRealtimeInterpreting(useRelay: boolean, scope: UtteranceScope): void {
    this.rtPending = []
    this.rtAudioSentToPlayer = false
    this.rtSource = ''
    this.rtSpoken = ''
    this.rtMarkerBuf = ''
    this.rtMarkerSeq = 0
    this.rtMarkers = []
    this.rtEmitted = false
    this.rtDeliveryId = `me-u${++this.utterSeq}`
    this.deps.openDelivery?.(this.rtDeliveryId)
    this.rtAudioBytesAtStart = this.deps.rtAudioBytesNow()
    this.deps.noteRtEvent()
    const rtOpts = { context: this.deps.buildContext() } // S8-15: translationsはvoice非対応(simulのみ固定可)
    let session: RealtimeTranslationSession
    const callbacks: RealtimeCallbacks = {
      onEvent: (ev) => {
        // close後のWSキューから遅延到着したイベントを完全に遮断する。
        if (this.deps.getRt() !== session || !this.commit(scope, 'translation', ev.kind)) return
        this.deps.noteRtEvent()
        switch (ev.kind) {
          case 'audio': {
            const buf = new ArrayBuffer(ev.pcm.byteLength)
            new Uint8Array(buf).set(ev.pcm)
            this.deps.addRtAudioBytes(ev.pcm.byteLength)
            if (process.env.JIDO_E2E === '1') {
              const total = this.deps.rtAudioBytesNow()
              console.log(`[dbg] rt audio +${ev.pcm.byteLength}B total=${total}B (${(total / 48000).toFixed(2)}s)`)
            }
            if (holdRealtimeAudio(this.deps.phaseNow())) this.rtPending.push(buf)
            else if (this.deps.sendRealtimeAudio(buf)) this.rtAudioSentToPlayer = true
            break
          }
          case 'inputTranscript':
            this.rtSource += ev.delta
            if (this.deps.phaseNow() === 'recording') {
              this.deps.setState({ phase: 'recording', partial: this.rtSource })
            }
            break
          case 'outputTranscript':
            this.rtSpoken += ev.delta
            // S-A6/R7: 確定後に拒否文と分かったら、その時点で送話を止める(以後の音声は getRt 不一致で捨てる)
            if (this.deps.phaseNow() === 'speaking' && looksLikeRefusal(this.rtSpoken)) {
              this.refuseRealtime(scope, session)
              break
            }
            this.emitSpeakMarkers(ev.delta)
            if (this.deps.phaseNow() === 'speaking') {
              this.deps.setState({ phase: 'speaking', text: this.rtSpoken })
            }
            break
          case 'error':
            // 訳音声が先着しても、訳文の無い原文は失敗として残す。訳文があればcancel側で回収する。
            if ((!this.rtAudioSentToPlayer || !this.rtSpoken.trim()) && this.recordRealtimeFailure(scope, new Error(ev.message))) {
              this.deps.onMessage?.(this.rtAudioSentToPlayer
                ? '翻訳中にエラーが発生しました。発言ログから翻訳を再試行できます'
                : '翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます')
            } else {
              this.deps.onMessage?.(`リアルタイム通訳エラー: ${ev.message}`)
            }
            this.deps.cancel('failed')
            break
        }
      }
    }
    session = useRelay && this.deps.realtimeFactory
      ? this.deps.realtimeFactory(this.deps.targetLang(), callbacks, rtOpts)
      : new RealtimeTranslateSession(getOpenAiApiKey() ?? '', this.deps.targetLang(), callbacks, rtOpts)
    this.deps.setRt(session)
    this.deps.setState({ phase: 'recording', partial: '' })
  }

  /**
   * S8-5: 通訳モード終了。マイク送信を止め、無音を送ってサーバVADの確定を促し、
   * 残出力をドレイン(イベント途絶800ms、最大5s)してからidleへ戻る
   */
  private async finishRealtime(scope: UtteranceScope): Promise<void> {
    const rt = this.deps.getRt()
    if (!rt || !this.commit(scope, 'translation', 'finalizing')) return
    // S-A6/R7(2026-09-10 OWNER承認): 確定までに届いた訳が拒否文なら、保留した訳音声を送らない
    if (looksLikeRefusal(this.rtSpoken)) {
      this.refuseRealtime(scope, rt)
      return
    }
    this.deps.setState({ phase: 'speaking', text: this.rtSpoken || '…' })
    for (const buf of this.rtPending) {
      if (this.deps.sendRealtimeAudio(buf)) this.rtAudioSentToPlayer = true
    }
    this.rtPending = []

    const { drainSilenceMs, drainMaxMs } = config.speak.realtime
    const tapAt = Date.now()
    const relayFlush = rt.flush
    relayFlush?.call(rt)
    const silence = new ArrayBuffer(2400) // Direct経路のみ: 50ms分のゼロPCM@24k(VAD終端促進)
    while (Date.now() - tapAt < drainMaxMs) {
      if (!this.owns(scope) || this.deps.phaseNow() !== 'speaking' || this.deps.getRt() !== rt) return
      if (!relayFlush) rt.sendAudio24(silence)
      await new Promise((r) => setTimeout(r, 150))
      // 最低1.5sは翻訳開始を待ち、その後イベントが途絶えたら完了とみなす
      if (Date.now() - tapAt >= 1500 && Date.now() - this.deps.lastRtEventAt() >= drainSilenceMs) break
    }
    if (!this.commit(scope, 'translation', 'final') || this.deps.phaseNow() !== 'speaking' || this.deps.getRt() !== rt) return

    this.deps.setRt(null)
    rt.close()
    // S15-2: 末尾の未確定文をマーカーとして確定させてから再生を終端する
    if (this.rtMarkerBuf.trim()) this.sendSpeakMarker(this.rtMarkerBuf.trim())
    this.rtMarkerBuf = ''
    if (!this.commit(scope, 'route', 'playback-end')) return
    this.deps.endStreamPlayback(false)

    const source = this.rtSource.trim()
    const spoken = this.rtSpoken.trim()
    if (source && !spoken && !this.rtAudioSentToPlayer) {
      // C3(監査 2026-09-24): 訳が返らなかった。原文を訳の欄へ入れて「話した」ことにしない
      this.recordRealtimeFailure(scope, new Error('translation-invalid-output'))
      this.deps.onMessage?.('翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます')
      if (!this.commit(scope, 'route', 'empty')) return
      this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
      this.finish(scope)
      return
    }
    const pair = finalizeTranscriptPair(source, spoken)
    if (pair) {
      if (!this.commit(scope, 'log', 'prepare')) return
      const id = this.rtDeliveryId
      this.rtEmitted = true
      this.deps.onSpoken?.(id, pair.source, pair.spoken || pair.source)
      // S4-6: 音声を実際に再生系へ投入した発話だけ送達を追跡する(投入ゼロは記録のみ)
      if (this.rtAudioSentToPlayer) {
        if (!this.commit(scope, 'log', 'delivery')) return
        this.deps.beginDelivery?.(id, pair.source, pair.spoken || pair.source, [...this.rtMarkers])
      }
      if (source && spoken) {
        if (!this.commit(scope, 'log', 'style')) return
        this.deps.store.addStylePair({ source, target: spoken, editedByUser: false, at: Date.now() })
      }
    }
    // S8-5(v2): 音声を送った場合はネイティブ再生の排水完了通知まで仮想マイク入力を維持する。
    // 送出ゼロなら完了通知を待たず、従来どおり即時復帰する。
    if (!this.rtAudioSentToPlayer) {
      if (!this.commit(scope, 'route', 'empty')) return
      this.deps.setState({ phase: 'idle' })
      this.finish(scope)
      return
    }
    // R10(v2): speakingウォッチドッグを「受信済み音声の実尺+余裕」で張り直す。
    // 既定30s固定では30秒超の訳が再生途中で切断された(実地 2026-08-07: 70秒録音→30秒訳)
    const bufferedMs = Math.round((this.deps.rtAudioBytesNow() - this.rtAudioBytesAtStart) / 48)
    this.deps.armSpeakingWatchdog(bufferedMs)
  }

  /**
   * S-A6/R7: 音声→音声通訳の拒否応答。段階パイプラインの拒否と同じく送話を止め、原文と失敗(再試行可)を記録する。
   * 再試行は文字の訳を更新するだけで、自動では送話しない(S66-2)。
   */
  private refuseRealtime(scope: UtteranceScope, rt: RealtimeTranslationSession): void {
    if (this.deps.getRt() !== rt) return
    this.deps.setRt(null)
    rt.close()
    this.rtPending = []
    this.deps.endStreamPlayback(true)
    this.recordRealtimeFailure(scope, new Error('translation-invalid-output'))
    this.deps.onMessage?.('翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます')
    this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
    this.finish(scope)
  }

  /** 原文を訳の無い失敗(再試行可)として1回だけ記録する。原文が無ければ何も残さない */
  private recordRealtimeFailure(scope: UtteranceScope, error: Error): boolean {
    const source = this.rtSource.trim()
    if (this.rtEmitted || !source || !this.commit(scope, 'log', 'translation-failed')) return false
    this.rtEmitted = true
    this.deps.onSpoken?.(`me-u${++this.utterSeq}`, source, '', classifyTranslationFailure(error))
    return true
  }

  async stopAndTranslate(): Promise<void> {
    if (this.deps.phaseNow() !== 'recording') return
    const scope = this.scope
    if (!scope || !this.owns(scope)) return
    if (this.deps.getRt()) return this.finishRealtime(scope)
    // Commit is the input boundary; flush/close may still be waiting for a final.
    this.deps.setState({ phase: 'translating', source: this.joinedText(), partial: '' })

    // 残りバッファを確定(finalイベント到達を最大2.5s待つ)
    const hadPartial = this.partial.length > 0
    if (hadPartial || this.parts.length === 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let waiter: (() => void) | undefined
      try {
        await new Promise<void>((resolve, reject) => {
          waiter = resolve
          this.finalWaiter = resolve
          timer = setTimeout(resolve, 2500)
          void Promise.resolve(this.stt?.flush?.()).catch(reject)
        })
      } finally {
        if (timer) clearTimeout(timer)
        if (this.finalWaiter === waiter) this.finalWaiter = null
      }
    }
    if (!this.owns(scope)) return
    try {
      // Detach before await: the old close can finish after the next admission.
      await this.closeStt()
    } catch (error) {
      if (!this.owns(scope)) return
      throw error
    }
    if (!this.commit(scope, 'stt', 'closed') || this.deps.phaseNow() !== 'translating') return

    const source = this.joinedText().trim()
    if (process.env.JIDO_E2E === '1') {
      console.log(`[dbg] seq commit source="${source}" parts=${this.parts.length}`)
    } else if (process.env.JIDO_DEBUG === '1') {
      console.log(`[dbg] seq commit sourceChars=${[...source].length} parts=${this.parts.length}`)
    }
    if (!source) {
      this.deps.setState({ phase: 'idle' })
      this.finish(scope)
      return
    }

    // S30-8: 翻訳できなかった発話は送話せず、原文と失敗を再試行用に残す。
    const target = this.deps.targetLang()
    let translated = ''
    let translationFailure: TranslationFailure | undefined
    let translator: Translator | null = null
    try {
      translator = await this.resolveTranslator()
    } catch (error) {
      if (!this.owns(scope)) return
      translationFailure = classifyTranslationFailure(error)
    }
    if (translator) {
      if (!this.commit(scope, 'translation', 'started')) return
      this.deps.setState({ phase: 'translating', source, partial: '' })
      try {
        let acc = ''
        for await (const delta of translator.translateStream({
          text: source,
          signal: scope.signal,
          targetLang: target,
          sourceLang: this.deps.getLangs().myLang,
          mode: 'speak',
          context: this.deps.store.promptContext(config.context.promptMaxTokens),
          styleExamples: this.deps.store
            .styleExamples()
            .map((p) => ({ source: p.source, target: p.target }))
        })) {
          if (!this.commit(scope, 'translation', delta) || this.deps.phaseNow() !== 'translating') return
          acc += delta
          this.deps.setState({ phase: 'translating', source, partial: acc })
        }
        const result = acc.trim()
        // S30-8: ガードレール誤作動の拒否文をそのまま相手へ読み上げない
        if (!result || looksLikeRefusal(result)) throw new Error('translation-invalid-output')
        translated = result
      } catch (err) {
        if (!this.owns(scope)) return
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] seq translate FAILED: ${(err as Error).message}`)
        } else if (process.env.JIDO_DEBUG === '1') {
          console.log(`[dbg] seq translate FAILED class=${contentFreeDebugErrorClass(err)}`)
        }
        translationFailure = classifyTranslationFailure(err)
      }
    } else {
      translationFailure ??= { kind: 'failed', reason: 'dependency-unavailable', retryable: true }
    }
    if (translationFailure) {
      if (!this.commit(scope, 'log', 'translation-failed')) return
      this.deps.onSpoken?.(`me-u${++this.utterSeq}`, source, '', translationFailure)
      this.deps.onMessage?.('翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます')
      this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
      this.finish(scope)
      return
    }
    if (!this.commit(scope, 'translation', translated) || this.deps.phaseNow() === 'idle') return
    await this.speakText(translated, source, scope)
  }

  /**
   * S30-9: 逐次通訳の翻訳レーン。
   * localは**speak専用のApple Translationプロセス**(相手ch字幕とも議事録LLMとも別プロセス)。
   * 旧実装は議事録と同じApple Foundation Modelsを使っており、議事録生成が走ると
   * 翻訳の初回トークンが0.6秒→19秒へ悪化して「翻訳中のまま出ない」事故になっていた(実測)。
   * cloudは従来どおり文脈・スタイルを注入できるLLM Rewriterを使う。
   */
  private async resolveTranslator(): Promise<Translator | null> {
    if (getProcessingMode() === 'local') {
      // S33-2: speakレーン専用プロセスの取得は単一マネージャ(登録簿が使い回しを保証)
      return getMtLane('speak')
    }
    const llm = await getLlm('speak')
    return llm ? new LlmTranslator(llm) : null
  }

  /** Speakバーからの直接発話 */
  async commitText(text: string): Promise<void> {
    if (this.deps.phaseNow() === 'recording' || this.deps.phaseNow() === 'live') return
    const scope = this.admit()
    if (!scope) return
    const trimmed = text.trim()
    if (!trimmed) {
      this.deps.setState({ phase: 'idle' })
      this.finish(scope)
      return
    }
    // S52-12: 直接発話もTTSは仮想マイクへ再生されるため、録音経路(startRecording)と同じ
    // ルート進入+仮想マイク健全性チェックを踏む(踏まないと既定入力が実マイクのままで
    // 相手に一切届かない)。二重進入はaudioRouteのdesired-state直列キューが冪等に合流し、
    // 退出は既存のidle遷移(コーディネータのsetState)に任せる=新しい退出経路を作らない
    const token = this.deps.startToken()
    try {
      const route = await this.deps.enterRoute()
      if (this.startWasSuperseded(scope, token)) return
      if (!route.ready) return this.refuseForRoute(scope, route.guard)
      this.deps.armVirtualMicHealthCheck()
    } catch (err) {
      if (!this.owns(scope)) return
      // 録音経路のcatch(S6-8)と同じ後始末。呼び元(IPC invoke)へは投げ直さず通知で閉じる
      this.deps.onMessage?.(`通訳モードの入力切替に失敗: ${(err as Error).message}`)
      this.deps.exitRoute()
      this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
      this.finish(scope)
      return
    }
    await this.speakText(trimmed, '', scope)
  }

  private async speakText(
    text: string,
    source: string,
    scope: UtteranceScope
  ): Promise<void> {
    if (!this.owns(scope)) return
    if (!text) {
      this.deps.setState({ phase: 'idle' })
      this.finish(scope)
      return
    }
    if (!this.commit(scope, 'tts', 'started')) return
    this.deps.setState({ phase: 'speaking', text })
    try {
      this.tts = createTts('speak', getProcessingMode())
      const wav = await this.tts.synthesize(text, { lang: this.deps.targetLang() })
      if (!this.commit(scope, 'tts', wav.byteLength) || this.deps.phaseNow() !== 'speaking') return
      if (wav.length === 0) {
        // SayTtsのcancel等は空WAVを返す。再生未投入だと完了通知(onPlaybackDone)が
        // 永遠に来ず、speaking固着→Listen相手ch停止の事故になる(R10)
        this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
        this.finish(scope)
        return
      }
      const durationMs = wavDurationMs(wav)
      if (durationMs !== undefined) this.deps.armSpeakingWatchdog(durationMs)
      if (!this.commit(scope, 'route', 'enqueue')) return
      this.deps.sendTtsAudio(toArrayBuffer(wav), durationMs)
      // 自分の発話も会話ログ・議事録へ記録する
      const pair = finalizeTranscriptPair(source || text, text)
      if (pair) {
        const id = `me-u${++this.utterSeq}`
        if (!this.commit(scope, 'log', 'spoken')) return
        this.deps.onSpoken?.(id, pair.source, pair.spoken || pair.source)
        if (!this.commit(scope, 'log', 'delivery')) return
        this.deps.beginDelivery?.(id, pair.source, pair.spoken || pair.source, [])
      }
      // スタイル学習データとして蓄積(録音経由のみ)
      if (source) {
        if (!this.commit(scope, 'log', 'style')) return
        this.deps.store.addStylePair({ source, target: text, editedByUser: false, at: Date.now() })
      }
    } catch {
      if (!this.owns(scope)) return
      // S52-11: TTS失敗を無言でidleへ戻さない。
      // リトライ・代替TTSはしない(CORE-6: 有界な損失は通知して受容する)
      this.deps.onMessage?.('音声合成に失敗したため、この発話は相手に再生されませんでした')
      this.deps.setState({ phase: 'idle', terminal: { kind: 'failed' } })
      this.finish(scope)
    }
  }

  private joinedText(): string {
    return [...this.parts, this.partial].filter(Boolean).join(' ')
  }

  /** S15-2/R22-3: 出力transcriptの確定文をマーカーとして送る(逐次通訳のハイライト用) */
  private emitSpeakMarkers(delta: string): void {
    this.rtMarkerBuf += delta
    const { sentences, rest } = takeCompleteSentences(this.rtMarkerBuf)
    this.rtMarkerBuf = rest
    for (const text of sentences) this.sendSpeakMarker(text)
  }

  private sendSpeakMarker(text: string): void {
    const marker: SpeakMarker = {
      id: this.rtMarkerSeq++,
      text,
      // この文の終端≒現時点までに受信した音声バイト数(ストリーム相対。±1秒精度=S15-2)
      endByteOffset: Math.max(0, this.deps.rtAudioBytesNow() - this.rtAudioBytesAtStart)
    }
    this.rtMarkers.push(marker) // S4-6: 送達補正の切り詰め判定に使う控え
    sendToWindow(this.deps.win(), IPC.M2R.SPEAK_AUDIO_MARKER, marker)
  }
}
