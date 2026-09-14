import { isNoiseText } from '@shared/segmentMerge'
import { rmsInt16 } from '@shared/pcm'
import { pcm16ToWav } from '@shared/wav'
import { initialVadState, updateVad, type VadConfig, type VadState } from '@shared/vad'
import type { SttEvent, SttSession, SttSessionOptions } from '../../src/main/pipeline/stt/SttProvider'
import { InferenceScheduler, type InferenceJob } from './scheduler'
import { inferWav } from './whisperClient'
import type { WhisperChannel, WhisperPoolConfig } from './serverPool'

/** パラメータは config.localWhisper に集約(不変条件「ハードコード禁止」)。 */
export interface StreamingSessionConfig extends WhisperPoolConfig {
  /** 初回partial後の再推論間隔ms(受信音声時計。初回は最小有声長へ到達したフレームで投入) */
  partialIntervalMs: number
  /** 1発話バッファの上限秒(超えたら強制final) */
  maxUtteranceSec: number
  /** S1-7: これ未満の有声長の発話窓は効果音・衝撃音として推論前に破棄する */
  minUtteranceSec: number
  /** S1-11: partial推論の入力を末尾この秒数に限定する(全量再送のO(n²)禁止) */
  partialWindowSec: number
  /** S1-11: この秒数を超えた長発話は短い無音の谷でソフト分割finalする */
  softSplitMinSec: number
  softSplitSilenceMs: number
  /** S1-11: 適応VAD(プリロール・ヒステリシス・ノイズフロア) */
  vad: VadConfig
}

/**
 * whisper-serverによる擬似ストリーミングSTTセッション(Audio Engine v4)。
 *
 * whisper-serverはファイル単位の推論しかできないため:
 * - 適応VAD(S1-11)で発話区間を検出し、開始時はプリロールを遡って含める
 * - 初回は最小有声長へ到達したフレーム、後続は音声時計でpartialIntervalMsごとに末尾窓をpartial推論
 * - 発話終了時はバッファをInferenceJobへスワップして即クリアし(S1-10、連結バグ根治)、
 *   スケジューラがfinalを絶対保証で直列実行する
 */
export class StreamingWhisperSession implements SttSession {
  private utterance: Int16Array[] = []
  private utteranceSamples = 0
  private utteranceVoicedSamples = 0
  private utteranceStartMs = 0
  private clockMs = 0 // 受信フレームから積算した音声時刻
  private lastPartialClockMs: number | null = null
  private vadState: VadState
  private preRoll: Array<{ samples: Int16Array; ms: number }> = []
  private preRollMs = 0
  private scheduler: InferenceScheduler
  private segSeq = 0
  private closed = false

  constructor(
    private cfg: StreamingSessionConfig,
    private session: SttSessionOptions
  ) {
    this.vadState = initialVadState(cfg.vad)
    this.scheduler = new InferenceScheduler(
      (job) => this.runJob(job),
      (err) => {
        if (!this.closed) this.session.onError(err)
      }
    )
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    const samples = new Int16Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength / 2)
    const frameMs = (samples.length / this.session.sampleRate) * 1000
    this.clockMs += frameMs

    const { state, edge, voiced } = updateVad(this.vadState, rmsInt16(samples), frameMs, this.cfg.vad)
    this.vadState = state

    if (edge === 'start') {
      // プリロールを遡って発話バッファの先頭へ(語頭欠け防止)。startMsも遡り点にする
      this.utterance = this.preRoll.map((f) => f.samples)
      this.utteranceSamples = this.utterance.reduce((n, f) => n + f.length, 0)
      this.utteranceVoicedSamples = 0
      this.utteranceStartMs = this.clockMs - frameMs - this.preRollMs
    }

    if (this.vadState.inSpeech || edge === 'end') {
      this.utterance.push(samples.slice())
      this.utteranceSamples += samples.length
      if (voiced) this.utteranceVoicedSamples += samples.length
    } else {
      this.pushPreRoll(samples, frameMs)
    }

    if (edge === 'end') {
      this.finalizeUtterance()
      return
    }
    if (this.vadState.inSpeech) {
      const utteranceSec = this.utteranceSamples / this.session.sampleRate
      const softSplit =
        utteranceSec >= this.cfg.softSplitMinSec &&
        this.vadState.silenceMs >= this.cfg.softSplitSilenceMs
      if (utteranceSec >= this.cfg.maxUtteranceSec || softSplit) {
        this.finalizeUtterance()
        // 発話は続いている扱い: 次フレームからは新しい発話として積む
        this.utteranceStartMs = this.clockMs
        return
      }
      this.offerPartial()
    }
  }

  /** PTT停止時など、無音を待たず現在のバッファを即時確定する */
  flush(): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.utteranceSamples > 0) {
      this.vadState = { ...this.vadState, inSpeech: false, silenceMs: 0 }
      this.finalizeUtterance()
    }
    return this.scheduler.drain()
  }

  async close(): Promise<void> {
    if (this.closed) return
    await this.flush()
    this.closed = true
    this.scheduler.close()
  }

  /** S1-10: バッファをジョブへスワップして即クリア。時刻はジョブが保持する。 */
  private finalizeUtterance(): void {
    const chunks = this.utterance
    const total = this.utteranceSamples
    let pcm: Int16Array | undefined
    const job: InferenceJob = {
      utteranceId: `u${this.segSeq}`, // トレース用(emit時のIDはrunJobが採番)
      // Frames are already owned. Concatenate only when dispatch actually reads this job.
      get pcm() { return pcm ??= concat(chunks, total) },
      voicedSamples: this.utteranceVoicedSamples,
      startMs: this.utteranceStartMs,
      endMs: this.clockMs,
      isFinal: true
    }
    this.utterance = []
    this.utteranceSamples = 0
    this.utteranceVoicedSamples = 0
    this.lastPartialClockMs = null
    // S1-7: 短い効果音・衝撃音は推論せず破棄(バッファはクリア済み)
    if (job.voicedSamples < this.session.sampleRate * this.cfg.minUtteranceSec) return
    this.scheduler.submitFinal(job)
  }

  private offerPartial(): void {
    if (this.utteranceVoicedSamples < this.session.sampleRate * this.cfg.minUtteranceSec) return
    // Only received audio advances cadence. The first eligible frame needs no interval wait.
    if (this.lastPartialClockMs !== null &&
        this.clockMs - this.lastPartialClockMs < this.cfg.partialIntervalMs) return
    this.lastPartialClockMs = this.clockMs
    const windowSamples = this.session.sampleRate * this.cfg.partialWindowSec
    // Freeze the frame list, not the PCM: later audio can append to the live utterance.
    const chunks = this.utterance.slice()
    const total = this.utteranceSamples
    let pcm: Int16Array | undefined
    this.scheduler.offerPartial({
      utteranceId: `u${this.segSeq}`,
      get pcm() { return pcm ??= concatTail(chunks, total, windowSamples) },
      voicedSamples: this.utteranceVoicedSamples,
      startMs: this.utteranceStartMs,
      isFinal: false
    })
  }

  private pushPreRoll(samples: Int16Array, frameMs: number): void {
    this.preRoll.push({ samples: samples.slice(), ms: frameMs })
    this.preRollMs += frameMs
    while (this.preRoll.length > 0 && this.preRollMs - this.preRoll[0].ms >= this.cfg.vad.preRollMs) {
      this.preRollMs -= this.preRoll[0].ms
      this.preRoll.shift()
    }
  }

  private async runJob(job: InferenceJob): Promise<void> {
    const wav = pcm16ToWav(job.pcm, this.session.sampleRate)
    // 'auto'も明示送信する(languageパラメータ省略時、whisper-serverはenに固定するため)
    const { text: raw, lang } = await inferWav(
      this.cfg,
      this.session.channel ?? 'remote',
      wav,
      this.session.language
    )
    const text = raw.trim()
    if (this.closed) return
    if (isNoiseText(text)) return
    const e: SttEvent = {
      // IDは「emit時」に採番する(スケジューラは直列なので発話順が保存される)。
      // noise finalではsegSeqを進めない=表示済みの孤児partialを次のfinalが同一IDで
      // 置換できる、という旧来のUIセマンティクスを維持する
      utteranceId: `u${this.segSeq}`,
      text,
      isFinal: job.isFinal,
      lang,
      startMs: job.startMs,
      endMs: job.isFinal ? job.endMs : undefined,
      speaker: 'S1' // 話者ラベルはDiarizingSttが上書きする(S10)
    }
    this.session.onEvent(e)
    if (job.isFinal) this.segSeq++
  }
}

function concat(chunks: Int16Array[], total: number): Int16Array {
  const out = new Int16Array(total)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}

/** 末尾windowSamplesぶんだけを連結する(partialのO(n²)防止) */
function concatTail(chunks: Int16Array[], total: number, windowSamples: number): Int16Array {
  if (total <= windowSamples) return concat(chunks, total)
  const out = new Int16Array(windowSamples)
  let remaining = windowSamples
  let o = windowSamples
  for (let i = chunks.length - 1; i >= 0 && remaining > 0; i--) {
    const c = chunks[i]
    const take = Math.min(c.length, remaining)
    out.set(c.subarray(c.length - take), o - take)
    o -= take
    remaining -= take
  }
  return out
}

export type { WhisperChannel }
