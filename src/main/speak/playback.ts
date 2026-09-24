import { resolveVirtualMicName } from '@shared/virtualMic'
import { parseWavPcm16 } from '@shared/wav'
import type { SpeakPlaybackPosition } from '@shared/playbackPosition'
import type { PcmPlayerPosition, PcmWriteAdmission } from '../audio/pcmPlayer'
import type { NinjaMicWriterDiagnosticsV1 } from '../audio/NinjaMicWriterDiagnostics'
import type { PlaybackTerminalFact } from '@shared/speechOutcome'
import type { NinjaMicPayloadCorrelation } from '../audio/NinjaMicWriteReceiptV2'
import { config } from '../config'

/**
 * S33-4b: AI音声再生の所有者(mainプロセス)。
 *
 * rendererの再生資産(audio/playback.ts=TTS / audio/speakStream.ts=ストリーム)を置き換え、
 * 音声PCMがIPC境界を渡らない(S33-1)再生側を実現する。
 *
 * - sink解決はここに一元化(S6-1)。**仮想マイクのみ**へ出力し、不在時はプレイヤーを
 *   一切起動しない=スピーカーへのフォールバック経路が存在しない(CORE-3/AP-05のクラス根絶)。
 *   旧「main/renderer解決乖離」(S6-1の実地事故)は解決点が1つになりクラスごと消滅
 * - CORE-1: 逐次TTS(speak-tts)とrealtime/live音声(speak-stream)は別プレイヤープロセス
 * - 再生位置(S15-2/S18-1)はヘルパーのposition報告(入力レートフレーム)を
 *   playedBytes(=frames*2)へ換算してrendererへ表示イベントとして流す
 * - S7-16(c): 起動直後のsink未解決は区間存命中1秒間隔で再解決し、途中から経路を確立する
 * - S14: 受領チャンク(chunksOut)/排水(playedFrames)/underrun・rebufferを集計する。
 *   経路未確立でも受領は数える(旧ミュートworkletが消費していた意味論=誤検知防止)
 */

/** realtime/live音声ストリームの入力レート(24kHz PCM16。旧worklet INPUT_SAMPLE_RATE) */
export const STREAM_INPUT_RATE = 24_000
/** done直後の遅延chunkを破棄する猶予(旧renderer DONE_CHUNK_GUARD_MS) */
const DONE_CHUNK_GUARD_MS = 500
/**
 * sink解決待ち・背圧中の保留チャンク上限。逐次通訳の訳音声は再生より速く届くため、
 * 最長発話(録音上限)の訳が訳文の伸びを含めて丸ごと収まる量にする(監査 2026-09-24 C2:
 * 旧30秒はヘルパーのリング30秒と合わせても約60秒で、長い発話の訳の途中を黙って捨てていた)。
 * 上限は暴走の歯止めであって、通常の発話で到達してはならない
 */
const CONSECUTIVE_PENDING_MAX_BYTES = STREAM_INPUT_RATE * 2 * Math.ceil((config.speak.phaseTimeoutMs.recording * 1.5) / 1_000)
const LIVE_PENDING_MAX_BYTES = STREAM_INPUT_RATE * 2 * 30
const SINK_RETRY_MS = 1_000

/** done後の遅延チャンクが孤児プレイヤーを作らないための純関数(旧rendererから移設)。 */
export function shouldAcceptSpeakChunk(
  lastDoneAt: number | null,
  now: number,
  guardMs = DONE_CHUNK_GUARD_MS
): boolean {
  return lastDoneAt === null || now - lastDoneAt >= guardMs
}

export interface PlaybackDeviceInfo {
  name: string
  inputs: number
  outputs: number
}

export interface PlaybackDeviceSnapshot {
  devices: readonly PlaybackDeviceInfo[]
  defaultInput: string
}

export interface SpeakPlayerHandlers {
  onPosition(position: PcmPlayerPosition): void
  onDrained(info: { playedFrames: number; ninjaMicWrite?: NinjaMicPayloadCorrelation }): void
  onError(message: string): void
  onExit(info: { reason: string }): void
  onWritable(): void
}

export interface SpeakPlayerLike {
  start(deviceName: string): void
  write(frame: ArrayBuffer | Buffer): PcmWriteAdmission
  end(): void
  abort(): void
  isRunning(): boolean
}

export interface SpeakPlaybackDeps {
  /** helperProcesses.createPcmPlayer('speak-tts'|'speak-stream', …)を注入する */
  createPlayer(
    session: 'speak-tts' | 'speak-stream',
    options: { inputRate: number; prerollMs?: number },
    handlers: SpeakPlayerHandlers
  ): SpeakPlayerLike
  /** CoreAudioデバイス一覧(helperProcesses.audioDeviceStatus) */
  deviceStatus(): Promise<PlaybackDeviceSnapshot>
  virtualMicCandidates: readonly string[]
  /** 再生位置イベント(S15-2/S18-1のrenderer表示駆動+経路⚠表示) */
  onPosition(position: SpeakPlaybackPosition): void
  /** graceful drain完了(finishRealtimeのspeaking→idle遷移の駆動源=R10) */
  onStreamDrained(): void
  /** TTS再生完了(逐次ローカルレーンのspeaking→idle遷移の駆動源=R10) */
  onTtsDone(): void
  /** Production nmws consumer. Omitted fixtures can prove playback only, never route commit. */
  writerDiagnostics?(): Promise<NinjaMicWriterDiagnosticsV1>
  onTerminalFact?(fact: PlaybackTerminalFact): void
  onMessage?(message: string): void
  retryMs?: number
}

export class SpeakPlayback {
  private stream: SpeakPlayerLike | null = null
  private streamActive = false
  private streamCompletionGeneration = 0
  private notifyOnDrained = false
  private pending: Buffer[] = []
  private pendingBytes = 0
  private resolving = false
  /** graceful endはsink解決/背圧の保留音声をflushしてからEOFを送る。 */
  private endAfterFlush = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private lastDoneAt: number | null = null
  /** プレイヤー世代。abort/再spawnで進む(rendererはliveマーカー破棄の同期に使う=S18-1) */
  private generation = 0
  private routed: boolean | null = null
  private sinkWarned = false
  private backpressureWarned = false

  // S14カウンタ(セッション・世代をまたぐ累計)
  private chunksOut = 0
  private pushPeak = 0
  private baseFrames = 0
  private genFrames = 0
  private baseUnderruns = 0
  private genUnderruns = 0
  private baseRebuffers = 0
  private genRebuffers = 0

  private tts: SpeakPlayerLike | null = null
  private ttsGeneration = 0
  private ttsCompleted = false
  private streamWriterBaseline: NinjaMicWriterDiagnosticsV1 | null = null
  private ttsWriterBaseline: NinjaMicWriterDiagnosticsV1 | null = null

  constructor(private readonly deps: SpeakPlaybackDeps) {}

  // ---- ストリームレーン(realtime/live 24kHz PCM16) ----

  pushStreamChunk(pcm: ArrayBuffer, lane: 'consecutive' | 'live' = 'consecutive'): { accepted: boolean; routedToMeeting: boolean; admission: 'admitted' | 'backpressure' | 'closed' } {
    const pendingMaxBytes = lane === 'live' ? LIVE_PENDING_MAX_BYTES : CONSECUTIVE_PENDING_MAX_BYTES
    const samples = new Int16Array(pcm)
    if (samples.length === 0) return { accepted: false, routedToMeeting: this.routed === true, admission: 'closed' }
    if (this.notifyOnDrained || !shouldAcceptSpeakChunk(this.lastDoneAt, Date.now())) {
      return { accepted: false, routedToMeeting: false, admission: 'closed' }
    }
    if (!this.streamActive) this.streamCompletionGeneration++
    this.streamActive = true
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i] / 32_768)
      if (a > this.pushPeak) this.pushPeak = a
    }
    const frame = Buffer.from(pcm)
    if (this.stream?.isRunning() && this.pending.length > 0) {
      // 保留分がある間の新しいchunkは後ろへ並べる(背圧が解けた直後に保留分を追い越さない)
      if (!this.queuePending(frame, pendingMaxBytes)) {
        this.reportBackpressure()
        return { accepted: false, routedToMeeting: false, admission: 'backpressure' }
      }
      this.flushPendingToPlayer(this.stream)
    } else if (this.stream?.isRunning()) {
      const admission = this.stream.write(frame)
      if (admission.kind !== 'admitted') {
        const queued = this.queuePending(frame, pendingMaxBytes)
        if (!queued) this.reportBackpressure()
        if (queued) this.noteChunkAccepted()
        return { accepted: queued, routedToMeeting: false, admission: queued ? 'admitted' : admission.kind }
      }
    } else {
      // sink解決待ち。確立時にまとめて流す(上限=リング容量相当)
      if (!this.queuePending(frame, pendingMaxBytes)) {
        this.reportBackpressure()
        return { accepted: false, routedToMeeting: false, admission: 'backpressure' }
      }
      this.ensureStreamSink()
    }
    this.noteChunkAccepted()
    return { accepted: true, routedToMeeting: this.routed === true, admission: 'admitted' }
  }

  /**
   * abort=true: barge-in・playback-stalled自動復旧の即時停止(完了通知なし)。
   * abort=false: graceful drain。残量を再生しきったdrained通知でonStreamDrainedを届ける。
   * sink解決中(最初のchunk直後の高速確定)は確立後にflush→endする。
   * プレイヤー不在(音声未送出・仮想マイク不在)のgracefulは即時完了扱い(speaking固着=R10防止)
   */
  endStream(abort: boolean): void {
    this.lastDoneAt = Date.now()
    this.streamActive = false
    this.clearRetry()
    const player = this.stream
    if (abort) {
      this.streamCompletionGeneration++
      this.notifyOnDrained = false
      this.endAfterFlush = false
      this.pending = []
      this.pendingBytes = 0
      if (player) {
        this.stream = null
        this.rolloverCounters()
        player.abort()
      }
      this.deps.onTerminalFact?.({ kind: 'cancelled', playbackGeneration: this.generation })
      return
    }
    if (player?.isRunning()) {
      this.notifyOnDrained = true
      this.endAfterFlush = true
      this.flushPendingToPlayer(player)
      return
    }
    if (this.resolving && this.pendingBytes > 0) {
      // 保留chunkはsink確立後に流してから終端する(旧rendererのiniting.then(finish)相当)
      this.notifyOnDrained = true
      this.endAfterFlush = true
      return
    }
    // 仮想マイク不在等で経路未確立のまま終端: chunkは送出不能だった(旧ミュートworkletと
    // 同じ帰結)。即時に完了を届けてspeakingを畳む
    this.pending = []
    this.pendingBytes = 0
    this.stream = null
    this.deps.onTerminalFact?.({ kind: 'undelivered', lastFact: 'none', reason: 'no-route' })
    const completionGeneration = this.streamCompletionGeneration
    queueMicrotask(() => {
      if (completionGeneration === this.streamCompletionGeneration) this.deps.onStreamDrained()
    })
  }

  /** barge-in: 両レーンを即時停止する(完了通知は出さない=呼び出し側がidleへ遷移する) */
  abortAll(): void {
    this.endStream(true)
    this.abortTts()
  }

  // ---- TTSレーン(逐次通訳ローカル/直接発話のWAV) ----

  async playTts(wav: Buffer | ArrayBuffer): Promise<{ routedToMeeting: boolean }> {
    const bytes = Buffer.isBuffer(wav) ? wav : Buffer.from(wav)
    this.abortTts()
    const generation = this.ttsGeneration
    const parsed = parseWavPcm16(bytes)
    if (!parsed) {
      this.deps.onMessage?.('TTS音声の形式を解析できないため再生できません(相手に届きません)')
      queueMicrotask(() => {
        if (generation === this.ttsGeneration) this.deps.onTerminalFact?.({
          kind: 'undelivered', lastFact: 'none', reason: 'route-closed'
        })
      })
      this.completeTtsSoon(generation)
      return { routedToMeeting: false }
    }
    const mono = parsed.channels === 1 ? parsed.data : downmixToMono(parsed.data, parsed.channels)
    let name: string | null = null
    try {
      const snapshot = await this.deps.deviceStatus()
      name = this.resolveSink(snapshot)
    } catch {
      name = null
    }
    if (generation !== this.ttsGeneration) return { routedToMeeting: false } // barge-in済み
    if (!name) {
      this.routed = false
      this.warnSinkOnce()
      this.emitUnroutedPosition()
      this.deps.onTerminalFact?.({ kind: 'undelivered', lastFact: 'none', reason: 'no-route' })
      this.completeTtsSoon(generation)
      return { routedToMeeting: false }
    }
    this.ttsWriterBaseline = await this.readWriterDiagnostics()
    if (generation !== this.ttsGeneration) return { routedToMeeting: false }
    this.generation += 1
    const emittedGeneration = this.generation
    const player = this.deps.createPlayer(
      'speak-tts',
      { inputRate: parsed.sampleRate, prerollMs: 0 },
      {
        onPosition: (p) => {
          if (this.tts !== player) return
          this.deps.onPosition({
            playedBytes: p.playedFrames * 2,
            playing: p.playing,
            routed: true,
            generation: emittedGeneration
          })
        },
        onDrained: (info) => this.completeTts(player, generation, info.playedFrames, info.ninjaMicWrite),
        onError: (message) => console.log(`[playback] tts: ${message}`),
        // 異常終了でも完了を届ける(speaking固着=R10防止。ウォッチドッグは最終安全網)
        onExit: (info) => {
          console.log(`[playback] ttsプレイヤーが異常終了: ${info.reason}`)
          this.failTts(player, generation)
        },
        onWritable: () => undefined
      }
    )
    this.tts = player
    this.ttsCompleted = false
    this.routed = true
    player.start(name)
    const write = player.write(mono)
    if (write.kind !== 'admitted') {
      player.abort()
      if (this.tts === player) this.tts = null
      this.deps.onTerminalFact?.({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
      return { routedToMeeting: false }
    }
    player.end()
    return { routedToMeeting: true }
  }

  /** barge-in等のTTS即時停止(完了通知なし) */
  abortTts(): void {
    this.ttsGeneration += 1
    const player = this.tts
    this.tts = null
    player?.abort()
    if (player) this.deps.onTerminalFact?.({ kind: 'cancelled', playbackGeneration: this.generation })
  }

  // ---- 観測(S14/S9-5) ----

  counters(): {
    chunksOut: number
    playedFrames: number
    underruns: number
    rebuffers: number
    pushPeak: number
    routed: boolean | null
  } {
    return {
      chunksOut: this.chunksOut,
      playedFrames: this.baseFrames + this.genFrames,
      underruns: this.baseUnderruns + this.genUnderruns,
      rebuffers: this.baseRebuffers + this.genRebuffers,
      pushPeak: this.pushPeak,
      routed: this.routed
    }
  }

  // ---- 内部: sink解決とストリームプレイヤー生成 ----

  private resolveSink(snapshot: PlaybackDeviceSnapshot): string | null {
    return resolveVirtualMicName(
      snapshot.devices.filter((device) => device.outputs > 0).map((device) => device.name),
      this.deps.virtualMicCandidates
    )
  }

  private ensureStreamSink(): void {
    if (!this.streamActive || this.resolving || this.retryTimer || this.stream) return
    this.resolving = true
    this.deps
      .deviceStatus()
      .then((snapshot) => {
        // endAfterFlush=解決中にgraceful endが来た: 保留chunkの排水まで面倒を見る
        if ((!this.streamActive && !this.endAfterFlush) || this.stream) {
          this.resolving = false
          return
        }
        const name = this.resolveSink(snapshot)
        if (!name) {
          this.resolving = false
          this.routed = false
          this.warnSinkOnce()
          this.emitUnroutedPosition()
          if (this.endAfterFlush) {
            this.finishPendingEnd()
            return
          }
          this.scheduleRetry()
          return
        }
        // S-A4: プレイヤー生成(書き込み診断の待ちを含む)が終わるまで「準備中」を保つ。
        // ここで準備中を外すと、その間の graceful end が受け取り済みの PCM を捨てて終端してしまう
        void this.spawnStream(name).finally(() => { this.resolving = false })
      })
      .catch(() => {
        this.resolving = false
        this.routed = false
        if (this.endAfterFlush) {
          this.finishPendingEnd()
          return
        }
        this.scheduleRetry()
      })
  }

  /** endAfterFlush中にsink確立へ至れなかった: 送出不能として即時完了を届ける(R10) */
  private finishPendingEnd(): void {
    this.endAfterFlush = false
    this.pending = []
    this.pendingBytes = 0
    this.deps.onTerminalFact?.({ kind: 'undelivered', lastFact: 'none', reason: 'no-route' })
    const notify = this.notifyOnDrained
    this.notifyOnDrained = false
    if (notify) this.deps.onStreamDrained()
  }

  private async spawnStream(deviceName: string): Promise<void> {
    const baseline = await this.readWriterDiagnostics()
    if ((!this.streamActive && !this.endAfterFlush) || this.stream) return
    this.streamWriterBaseline = baseline
    this.rolloverCounters()
    this.generation += 1
    const generation = this.generation
    const player = this.deps.createPlayer(
      'speak-stream',
      { inputRate: STREAM_INPUT_RATE },
      {
        onPosition: (p) => this.onStreamPosition(player, generation, p),
        onDrained: (info) => this.onStreamDrainedEvent(player, info.playedFrames, info.ninjaMicWrite),
        onError: (message) => console.log(`[playback] stream: ${message}`),
        onExit: (info) => this.onStreamExit(player, info),
        onWritable: () => this.flushPendingToPlayer(player)
      }
    )
    this.stream = player
    this.routed = true
    this.sinkWarned = false
    player.start(deviceName)
    this.flushPendingToPlayer(player)
  }

  private queuePending(frame: Buffer, maxBytes: number): boolean {
    if (this.pendingBytes + frame.byteLength > maxBytes) return false
    this.pending.push(Buffer.from(frame))
    this.pendingBytes += frame.byteLength
    return true
  }

  private flushPendingToPlayer(player: SpeakPlayerLike): void {
    if (this.stream !== player || !player.isRunning()) return
    while (this.pending.length > 0) {
      const frame = this.pending[0]
      const admission = player.write(frame)
      if (admission.kind !== 'admitted') return
      this.pending.shift()
      this.pendingBytes -= frame.byteLength
      if (admission.backpressured) break
    }
    if (this.pending.length === 0 && this.endAfterFlush) {
      this.endAfterFlush = false
      player.end()
    }
  }

  private reportBackpressure(): void {
    this.routed = false
    if (!this.backpressureWarned) {
      this.backpressureWarned = true
      this.deps.onMessage?.('⚠ 仮想マイクへの音声キューが上限に達したため、この音声は送出していません')
    }
    this.deps.onTerminalFact?.({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
  }

  private noteChunkAccepted(): void {
    this.chunksOut += 1
    this.backpressureWarned = false
  }

  private onStreamPosition(player: SpeakPlayerLike, generation: number, p: PcmPlayerPosition): void {
    if (this.stream !== player) return
    this.genFrames = p.playedFrames
    this.genUnderruns = p.underruns
    this.genRebuffers = p.rebuffers
    this.deps.onPosition({
      playedBytes: p.playedFrames * 2,
      playing: p.playing,
      routed: true,
      generation
    })
  }

  private onStreamDrainedEvent(
    player: SpeakPlayerLike,
    playedFrames: number,
    ninjaMicWrite?: NinjaMicPayloadCorrelation
  ): void {
    if (this.stream !== player) return
    this.stream = null
    this.rolloverCounters()
    const notify = this.notifyOnDrained
    this.notifyOnDrained = false
    const completionGeneration = this.streamCompletionGeneration
    if (notify) this.publishTerminal(this.streamWriterBaseline, this.generation, playedFrames, ninjaMicWrite,
      () => completionGeneration === this.streamCompletionGeneration, () => this.deps.onStreamDrained())
  }

  private onStreamExit(player: SpeakPlayerLike, info: { reason: string }): void {
    if (this.stream !== player) return
    this.stream = null
    this.rolloverCounters()
    this.routed = false
    this.deps.onTerminalFact?.({ kind: 'failed', retryable: true, reason: 'adapter-failed' })
    // drain待ち中の死亡でもspeaking→idleの駆動を絶やさない(R10)
    if (this.notifyOnDrained) {
      this.notifyOnDrained = false
      this.endAfterFlush = false
      this.pending = []
      this.pendingBytes = 0
      this.deps.onStreamDrained()
      return
    }
    if (this.streamActive) {
      this.deps.onMessage?.(`AI音声の再生が異常終了しました(${info.reason})。再確立を試みます`)
      this.scheduleRetry()
    }
  }

  private scheduleRetry(): void {
    if (!this.streamActive || this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.ensureStreamSink()
    }, this.deps.retryMs ?? SINK_RETRY_MS)
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  /** 世代交代: 現世代の観測値を累計へ繰り入れる(counters()の単調増加を保つ) */
  private rolloverCounters(): void {
    this.baseFrames += this.genFrames
    this.baseUnderruns += this.genUnderruns
    this.baseRebuffers += this.genRebuffers
    this.genFrames = 0
    this.genUnderruns = 0
    this.genRebuffers = 0
  }

  private warnSinkOnce(): void {
    if (this.sinkWarned) return
    this.sinkWarned = true
    this.deps.onMessage?.(
      `AI音声の送出口(仮想マイク)が見つかりません(候補: ${this.deps.virtualMicCandidates.join(' | ')})。⚙のセットアップをご確認ください`
    )
  }

  /** 経路不成立をrendererの⚠表示へ伝える(音声は流さない=フェイルクローズ) */
  private emitUnroutedPosition(): void {
    this.deps.onPosition({
      playedBytes: 0,
      playing: false,
      routed: false,
      generation: this.generation
    })
  }

  private completeTts(
    player: SpeakPlayerLike,
    generation: number,
    playedFrames = 0,
    ninjaMicWrite?: NinjaMicPayloadCorrelation
  ): void {
    if (this.tts !== player || generation !== this.ttsGeneration || this.ttsCompleted) return
    this.ttsCompleted = true
    this.tts = null
    this.publishTerminal(this.ttsWriterBaseline, generation, playedFrames, ninjaMicWrite,
      () => generation === this.ttsGeneration, () => this.deps.onTtsDone())
  }

  private failTts(player: SpeakPlayerLike, generation: number): void {
    if (this.tts !== player || generation !== this.ttsGeneration || this.ttsCompleted) return
    this.ttsCompleted = true
    this.tts = null
    this.deps.onTerminalFact?.({ kind: 'failed', retryable: true, reason: 'adapter-failed' })
    this.deps.onTtsDone()
  }

  /** プレイヤーを起動しない失敗経路の完了通知(呼び出し元の同期処理を追い越さない) */
  private completeTtsSoon(generation: number): void {
    queueMicrotask(() => {
      if (generation !== this.ttsGeneration) return
      this.deps.onTtsDone()
    })
  }

  private async readWriterDiagnostics(): Promise<NinjaMicWriterDiagnosticsV1 | null> {
    try { return await this.deps.writerDiagnostics?.() ?? null } catch { return null }
  }

  private publishTerminal(
    before: NinjaMicWriterDiagnosticsV1 | null,
    playbackGeneration: number,
    playedFrames: number,
    ninjaMicWrite: NinjaMicPayloadCorrelation | undefined,
    ownsCompletion: () => boolean,
    done: () => void
  ): void {
    if (ninjaMicWrite?.kind === 'payload-committed') {
      const receipt = ninjaMicWrite.receipt
      this.deps.onTerminalFact?.({
        kind: 'ninjamic-payload-committed', playbackGeneration, playedFrames,
        ownerClientId: receipt.ownerClientId, ownerGeneration: receipt.ownerGeneration,
        ownerProcessId: receipt.ownerProcessId,
        helperGeneration: receipt.helperGeneration.toString(), routeSequence: receipt.routeSequence.toString(),
        descriptorSequence: receipt.descriptorSequence.toString(),
        descriptorStartFrameCursor: receipt.descriptorStartFrameCursor.toString(),
        descriptorEndFrameCursor: receipt.descriptorEndFrameCursor.toString(),
        observedCommittedFrameCounter: receipt.observedCommittedFrameCounter.toString(),
        payloadByteCount: receipt.payloadByteCount.toString(), payloadSha256: receipt.payloadSha256,
        confirmation: 'nmwr-v2-exact'
      })
      done()
      return
    }
    if (!this.deps.writerDiagnostics) {
      this.deps.onTerminalFact?.({
        kind: 'playback-completed', playbackGeneration, playedFrames, routeProof: 'diagnostics-unavailable'
      })
      done()
      return
    }
    void this.readWriterDiagnostics().then((after) => {
      if (!ownsCompletion()) return
      let fact: PlaybackTerminalFact
      if (!before || !after) {
        fact = { kind: 'playback-completed', playbackGeneration, playedFrames, routeProof: 'diagnostics-unavailable' }
      } else if (before.phase !== 'Owned' || after.phase !== 'Owned') {
        fact = { kind: 'playback-completed', playbackGeneration, playedFrames, routeProof: 'writer-not-owned' }
      } else if (before.ownerClientId !== after.ownerClientId ||
        before.ownerGeneration !== after.ownerGeneration || before.ownerProcessId !== after.ownerProcessId) {
        fact = { kind: 'playback-completed', playbackGeneration, playedFrames, routeProof: 'writer-generation-changed' }
      } else if (after.committedFrameCounter <= before.committedFrameCounter) {
        fact = { kind: 'playback-completed', playbackGeneration, playedFrames, routeProof: 'counter-not-advanced' }
      } else {
        fact = {
          kind: 'driver-progress-observed',
          playbackGeneration,
          playedFrames,
          ownerClientId: after.ownerClientId,
          ownerGeneration: after.ownerGeneration,
          ownerProcessId: after.ownerProcessId,
          committedFrameCounterBefore: before.committedFrameCounter.toString(),
          committedFrameCounterAfter: after.committedFrameCounter.toString(),
          committedFramesObserved: (after.committedFrameCounter - before.committedFrameCounter).toString(),
          confirmation: 'payload-uncorrelated'
        }
      }
      this.deps.onTerminalFact?.(fact)
      done()
    })
  }
}


/** インタリーブPCM16をモノラルへ(各フレームの全chを平均)。TTSの非モノラルWAV対策 */
function downmixToMono(data: Buffer, channels: number): Buffer {
  const frames = Math.floor(data.byteLength / 2 / channels)
  const out = Buffer.alloc(frames * 2)
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0
    for (let ch = 0; ch < channels; ch++) {
      sum += data.readInt16LE((frame * channels + ch) * 2)
    }
    out.writeInt16LE(Math.round(sum / channels), frame * 2)
  }
  return out
}
