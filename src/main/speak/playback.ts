import { resolveVirtualMicName } from '@shared/virtualMic'
import { parseWavPcm16 } from '@shared/wav'
import type { SpeakPlaybackPosition } from '@shared/playbackPosition'
import type { PcmPlayerPosition } from '../audio/pcmPlayer'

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
/** sink解決待ちの保留チャンク上限(約30秒分。リング容量と同じ意味) */
const PENDING_MAX_BYTES = STREAM_INPUT_RATE * 2 * 30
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
  onDrained(info: { playedFrames: number }): void
  onError(message: string): void
  onExit(info: { reason: string }): void
}

export interface SpeakPlayerLike {
  start(deviceName: string): void
  write(frame: ArrayBuffer | Buffer): boolean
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
  onMessage?(message: string): void
  retryMs?: number
}

export class SpeakPlayback {
  private stream: SpeakPlayerLike | null = null
  private streamActive = false
  private notifyOnDrained = false
  private pending: Buffer[] = []
  private pendingBytes = 0
  private resolving = false
  /** endStream(false)がsink解決中に呼ばれた: 確立後にflush→endする */
  private endAfterSpawn = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private lastDoneAt: number | null = null
  /** プレイヤー世代。abort/再spawnで進む(rendererはliveマーカー破棄の同期に使う=S18-1) */
  private generation = 0
  private routed: boolean | null = null
  private sinkWarned = false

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

  constructor(private readonly deps: SpeakPlaybackDeps) {}

  // ---- ストリームレーン(realtime/live 24kHz PCM16) ----

  pushStreamChunk(pcm: ArrayBuffer): { accepted: boolean; routedToMeeting: boolean } {
    const samples = new Int16Array(pcm)
    if (samples.length === 0) return { accepted: false, routedToMeeting: this.routed === true }
    if (!shouldAcceptSpeakChunk(this.lastDoneAt, Date.now())) {
      return { accepted: false, routedToMeeting: false }
    }
    this.streamActive = true
    this.chunksOut += 1
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i] / 32_768)
      if (a > this.pushPeak) this.pushPeak = a
    }
    const frame = Buffer.from(pcm)
    if (this.stream?.isRunning()) {
      this.stream.write(frame)
    } else {
      // sink解決待ち。確立時にまとめて流す(上限=リング容量相当)
      if (this.pendingBytes + frame.byteLength <= PENDING_MAX_BYTES) {
        this.pending.push(frame)
        this.pendingBytes += frame.byteLength
      }
      this.ensureStreamSink()
    }
    return { accepted: true, routedToMeeting: this.routed === true }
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
      this.notifyOnDrained = false
      this.endAfterSpawn = false
      this.pending = []
      this.pendingBytes = 0
      if (player) {
        this.stream = null
        this.rolloverCounters()
        player.abort()
      }
      return
    }
    if (player?.isRunning()) {
      this.pending = []
      this.pendingBytes = 0
      this.notifyOnDrained = true
      player.end()
      return
    }
    if (this.resolving && this.pendingBytes > 0) {
      // 保留chunkはsink確立後に流してから終端する(旧rendererのiniting.then(finish)相当)
      this.notifyOnDrained = true
      this.endAfterSpawn = true
      return
    }
    // 仮想マイク不在等で経路未確立のまま終端: chunkは送出不能だった(旧ミュートworkletと
    // 同じ帰結)。即時に完了を届けてspeakingを畳む
    this.pending = []
    this.pendingBytes = 0
    this.stream = null
    queueMicrotask(() => this.deps.onStreamDrained())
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
      this.completeTtsSoon(generation)
      return { routedToMeeting: false }
    }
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
        onDrained: () => this.completeTts(player, generation),
        onError: (message) => console.log(`[playback] tts: ${message}`),
        // 異常終了でも完了を届ける(speaking固着=R10防止。ウォッチドッグは最終安全網)
        onExit: (info) => {
          console.log(`[playback] ttsプレイヤーが異常終了: ${info.reason}`)
          this.completeTts(player, generation)
        }
      }
    )
    this.tts = player
    this.ttsCompleted = false
    this.routed = true
    player.start(name)
    player.write(mono)
    player.end()
    return { routedToMeeting: true }
  }

  /** barge-in等のTTS即時停止(完了通知なし) */
  abortTts(): void {
    this.ttsGeneration += 1
    const player = this.tts
    this.tts = null
    player?.abort()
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
        this.resolving = false
        // endAfterSpawn=解決中にgraceful endが来た: 保留chunkの排水まで面倒を見る
        if ((!this.streamActive && !this.endAfterSpawn) || this.stream) return
        const name = this.resolveSink(snapshot)
        if (!name) {
          this.routed = false
          this.warnSinkOnce()
          this.emitUnroutedPosition()
          if (this.endAfterSpawn) {
            this.finishPendingEnd()
            return
          }
          this.scheduleRetry()
          return
        }
        this.spawnStream(name)
      })
      .catch(() => {
        this.resolving = false
        this.routed = false
        if (this.endAfterSpawn) {
          this.finishPendingEnd()
          return
        }
        this.scheduleRetry()
      })
  }

  /** endAfterSpawn中にsink確立へ至れなかった: 送出不能として即時完了を届ける(R10) */
  private finishPendingEnd(): void {
    this.endAfterSpawn = false
    this.pending = []
    this.pendingBytes = 0
    const notify = this.notifyOnDrained
    this.notifyOnDrained = false
    if (notify) this.deps.onStreamDrained()
  }

  private spawnStream(deviceName: string): void {
    this.rolloverCounters()
    this.generation += 1
    const generation = this.generation
    const player = this.deps.createPlayer(
      'speak-stream',
      { inputRate: STREAM_INPUT_RATE },
      {
        onPosition: (p) => this.onStreamPosition(player, generation, p),
        onDrained: () => this.onStreamDrainedEvent(player),
        onError: (message) => console.log(`[playback] stream: ${message}`),
        onExit: (info) => this.onStreamExit(player, info)
      }
    )
    this.stream = player
    this.routed = true
    this.sinkWarned = false
    player.start(deviceName)
    for (const frame of this.pending) player.write(frame)
    this.pending = []
    this.pendingBytes = 0
    if (this.endAfterSpawn) {
      // 解決中に届いたgraceful end: flush済みの残量を再生しきって終端する
      this.endAfterSpawn = false
      player.end()
    }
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

  private onStreamDrainedEvent(player: SpeakPlayerLike): void {
    if (this.stream !== player) return
    this.stream = null
    this.rolloverCounters()
    const notify = this.notifyOnDrained
    this.notifyOnDrained = false
    if (notify) this.deps.onStreamDrained()
  }

  private onStreamExit(player: SpeakPlayerLike, info: { reason: string }): void {
    if (this.stream !== player) return
    this.stream = null
    this.rolloverCounters()
    this.routed = false
    // drain待ち中の死亡でもspeaking→idleの駆動を絶やさない(R10)
    if (this.notifyOnDrained) {
      this.notifyOnDrained = false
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

  private completeTts(player: SpeakPlayerLike, generation: number): void {
    if (this.tts !== player || generation !== this.ttsGeneration || this.ttsCompleted) return
    this.ttsCompleted = true
    this.tts = null
    this.deps.onTtsDone()
  }

  /** プレイヤーを起動しない失敗経路の完了通知(呼び出し元の同期処理を追い越さない) */
  private completeTtsSoon(generation: number): void {
    queueMicrotask(() => {
      if (generation !== this.ttsGeneration) return
      this.deps.onTtsDone()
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
