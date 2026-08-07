import { existsSync } from 'node:fs'
import { isNoiseText } from '@shared/segmentMerge'
import { rmsInt16 } from '@shared/pcm'
import { pcm16ToWav } from '@shared/wav'
import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from './SttProvider'
import { ensureServer, stopAllServers, type WhisperChannel } from './serverPool'
import { inferWav } from './whisperClient'

/** パラメータは config.localWhisper に集約(不変条件「ハードコード禁止」)。 */
export interface LocalWhisperOptions {
  serverBin: string // whisper-server(arm64+Metalビルド)のパス
  modelPath: string // ggml-large-v3-turbo.bin
  /** S1-9: チャンネル別whisper-serverプロセスのポート(mutex直列化の分離) */
  ports: Record<WhisperChannel, number>
  threads: number
  /** 無音がこのms続いたら発話確定 */
  endpointSilenceMs: number
  /** partial推論の最短間隔ms(前回の推論完了後に次をスケジュール) */
  partialIntervalMs: number
  /** 1発話バッファの上限秒(超えたら強制final) */
  maxUtteranceSec: number
  /** これ未満の発話バッファはfinal推論せず破棄 */
  minUtteranceSec: number
  /** 発話検出のRMS閾値(int16スケール) */
  speechRmsThreshold: number
}

/**
 * whisper.cpp(whisper-server, Metal)によるローカル完結ストリーミングSTT。
 * ネットワーク往復ゼロ・API費用ゼロ・キー不要(docs/ARCHITECTURE.md §5a)。
 *
 * whisper-serverはファイル単位の推論しかできないため、擬似ストリーミングを行う:
 * - 音声フレームを発話バッファに蓄積(エネルギーVADで発話開始/終了を検出)
 * - 発話中は partialIntervalMs 毎にバッファ全体を /inference へ投げ partial を出す
 * - 無音 endpointSilenceMs で final を出しバッファをクリア
 */
export class LocalWhisperStt implements SttProvider {
  readonly name = 'local-whisper'
  private opts: LocalWhisperOptions

  constructor(opts: LocalWhisperOptions) {
    this.opts = { ...opts }
  }

  async start(sessionOpts: SttSessionOptions): Promise<SttSession> {
    if (!existsSync(this.opts.serverBin)) {
      throw new Error(`whisper-server not found: ${this.opts.serverBin}(README「ローカルSTT」参照)`)
    }
    if (!existsSync(this.opts.modelPath)) {
      throw new Error(`whisperモデルがありません: ${this.opts.modelPath}(npm run setup:models)`)
    }
    await ensureServer(this.opts, sessionOpts.channel ?? 'remote')
    return new LocalWhisperSession(this.opts, sessionOpts)
  }
}

/** アプリ終了時に呼ぶ(main/index.tsのwill-quit) */
export function stopWhisperServer(): void {
  stopAllServers()
}

class LocalWhisperSession implements SttSession {
  private utterance: Int16Array[] = [] // 現在の発話バッファ(16kHz mono PCM16)
  private utteranceSamples = 0
  private utteranceVoicedSamples = 0
  private inSpeech = false
  private silenceMs = 0
  private utteranceStartMs = 0
  private clockMs = 0 // 受信フレームから積算した音声時刻
  private inferBusy = false
  private pendingPartial = false
  private pendingFinal = false
  private partialTimer: ReturnType<typeof setInterval>
  private segSeq = 0
  private closed = false

  constructor(
    private opts: LocalWhisperOptions,
    private session: SttSessionOptions
  ) {
    this.partialTimer = setInterval(() => {
      if (this.inSpeech && !this.inferBusy) void this.runInference(false)
    }, this.opts.partialIntervalMs)
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    const samples = new Int16Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength / 2)
    const frameMs = (samples.length / this.session.sampleRate) * 1000
    this.clockMs += frameMs

    const rms = rmsInt16(samples)
    const isSpeech = rms > this.opts.speechRmsThreshold

    if (isSpeech) {
      if (!this.inSpeech) {
        this.inSpeech = true
        this.utteranceStartMs = this.clockMs - frameMs
      }
      this.silenceMs = 0
    } else if (this.inSpeech) {
      this.silenceMs += frameMs
    }

    if (this.inSpeech) {
      this.utterance.push(samples.slice())
      this.utteranceSamples += samples.length
      if (isSpeech) this.utteranceVoicedSamples += samples.length

      const utteranceSec = this.utteranceSamples / this.session.sampleRate
      if (this.silenceMs >= this.opts.endpointSilenceMs || utteranceSec >= this.opts.maxUtteranceSec) {
        this.finalizeUtterance()
      }
    }
  }

  private finalizeUtterance(): void {
    this.inSpeech = false
    this.silenceMs = 0
    void this.runInference(true)
  }

  /** PTT停止時など、無音を待たず現在のバッファを即時確定する */
  flush(): void {
    if (this.utteranceSamples > 0) this.finalizeUtterance()
  }

  private async runInference(isFinal: boolean): Promise<void> {
    if (this.inferBusy) {
      // 実行中なら完了後に追走する(finalは絶対に落とさない)
      if (isFinal) this.pendingFinal = true
      else this.pendingPartial = true
      return
    }
    const buf = concat(this.utterance, this.utteranceSamples)
    const voicedSamples = this.utteranceVoicedSamples
    if (isFinal) {
      this.utterance = []
      this.utteranceSamples = 0
      this.utteranceVoicedSamples = 0
    }
    // 短い効果音をpartialとして先に表示して残さないため、finalだけでなくpartial推論も
    // 同じ有声長へ到達するまで開始しない。
    if (voicedSamples < this.session.sampleRate * this.opts.minUtteranceSec) {
      return
    }

    this.inferBusy = true
    try {
      const { text: raw, lang } = await this.infer(buf)
      const text = raw.trim()
      if (this.closed) return
      const noise = isNoiseText(text)
      if (isFinal) {
        if (!noise) {
          this.emit(text, true, lang)
          this.segSeq++
        }
      } else if (!noise) {
        this.emit(text, false, lang)
      }
    } catch (err) {
      this.session.onError(err as Error)
    } finally {
      this.inferBusy = false
      if (this.pendingFinal) {
        this.pendingFinal = false
        this.pendingPartial = false
        void this.runInference(true)
      } else if (this.pendingPartial && this.inSpeech) {
        this.pendingPartial = false
        void this.runInference(false)
      }
    }
  }

  private emit(text: string, isFinal: boolean, lang?: string): void {
    const e: SttEvent = {
      utteranceId: `u${this.segSeq}`,
      text,
      isFinal,
      lang,
      startMs: this.utteranceStartMs,
      endMs: isFinal ? this.clockMs : undefined,
      speaker: 'S1' // ローカル版はdiarizationなし(docs/ARCHITECTURE.md §5a)
    }
    this.session.onEvent(e)
  }

  private async infer(pcm: Int16Array): Promise<{ text: string; lang?: string }> {
    const wav = pcm16ToWav(pcm, this.session.sampleRate)
    // 'auto'も明示送信する(languageパラメータ省略時、whisper-serverはenに固定するため)
    return inferWav(this.opts, this.session.channel ?? 'remote', wav, this.session.language)
  }

  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.partialTimer)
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
