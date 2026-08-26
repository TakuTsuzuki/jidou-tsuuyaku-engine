import OpenAI from 'openai'
import { resampleLinear } from '@shared/pcm'
import { config } from '../../config'
import type {
  StreamingTtsOptions,
  StreamingTtsProvider,
  TtsStream,
  TtsStreamCallbacks
} from './StreamingTtsProvider'
import { getOpenAiApiKey } from '../../credentials'

/**
 * S16-4: OpenAI TTSによる文単位の疑似ストリーミング実装(Cartesia縮退用)。
 * append()されたテキストをキューし、直列に synthesize→WAVパース→24kHzへリサンプル→onAudio。
 * prosodyはチャンク間で連続しない(真のストリーミングはcartesia.ts)。
 */
export class OpenAiStreamTts implements StreamingTtsProvider {
  readonly name = 'openai-stream'
  private client: OpenAI

  constructor(apiKey: string = getOpenAiApiKey() ?? '') {
    this.client = new OpenAI({ apiKey })
  }

  openStream(opts: StreamingTtsOptions, cb: TtsStreamCallbacks): TtsStream {
    return new OpenAiTtsStream(this.client, opts, cb)
  }
}

class OpenAiTtsStream implements TtsStream {
  private queue: string[] = []
  private pumping = false
  private flushed = false
  private cancelled = false
  private aborter: AbortController | null = null

  constructor(
    private client: OpenAI,
    private opts: StreamingTtsOptions,
    private cb: TtsStreamCallbacks
  ) {}

  append(text: string): void {
    if (this.cancelled || this.flushed) return
    if (text.trim() === '') return
    this.queue.push(text)
    void this.pump()
  }

  flush(): void {
    if (this.cancelled || this.flushed) return
    this.flushed = true
    // キューが空でpump休止中ならこの場で完了
    if (!this.pumping && this.queue.length === 0) this.cb.onDone()
  }

  cancel(): void {
    this.cancelled = true
    this.queue = []
    this.aborter?.abort()
  }

  /** キューを直列に合成する(同時リクエストしない=順序保存) */
  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.queue.length > 0 && !this.cancelled) {
        const text = this.queue.shift() as string
        try {
          const wav = await this.synthesize(text)
          if (this.cancelled) return
          const pcm = wavToPcm24k(wav, this.opts.sampleRate)
          if (pcm.length > 0) this.cb.onAudio(pcm)
        } catch (err) {
          if (this.cancelled) return
          this.cb.onError(err as Error)
        }
      }
    } finally {
      this.pumping = false
      if (this.flushed && !this.cancelled && this.queue.length === 0) this.cb.onDone()
    }
  }

  private async synthesize(text: string): Promise<Buffer> {
    this.aborter = new AbortController()
    const res = await this.client.audio.speech.create(
      {
        model: config.tts.openai.model,
        voice: this.opts.voice ?? config.tts.openai.voice,
        input: text,
        response_format: 'wav'
      },
      { signal: this.aborter.signal }
    )
    return Buffer.from(await res.arrayBuffer())
  }
}

/**
 * WAV(PCM16)をパースしtargetRateのPCM16 monoへリサンプルする。
 * OpenAI TTSのwavは24kHzだが、fmtチャンクを読んで48k/22.05k等にも対応する。
 */
export function wavToPcm24k(wav: Buffer, targetRate: number): Buffer {
  const parsed = parseWavPcm16(wav)
  if (parsed.sampleRate === targetRate) {
    return Buffer.from(parsed.samples.buffer, parsed.samples.byteOffset, parsed.samples.byteLength)
  }
  const f32 = new Float32Array(parsed.samples.length)
  for (let i = 0; i < parsed.samples.length; i++) f32[i] = parsed.samples[i] / 32768
  const out = resampleLinear(f32, parsed.sampleRate, targetRate)
  const pcm = new Int16Array(out.length)
  for (let i = 0; i < out.length; i++) {
    const v = Math.round(out[i] * 32768)
    pcm[i] = Math.max(-32768, Math.min(32767, v))
  }
  return Buffer.from(pcm.buffer)
}

/** WAVチャンク走査でfmt/dataを読みPCM16 monoサンプル列を得る(ステレオは平均でダウンミックス) */
export function parseWavPcm16(wav: Buffer): { samples: Int16Array; sampleRate: number } {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file')
  }
  let sampleRate = 0
  let channels = 0
  let bits = 0
  let data: Buffer | null = null
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= wav.length) {
      channels = wav.readUInt16LE(body + 2)
      sampleRate = wav.readUInt32LE(body + 4)
      bits = wav.readUInt16LE(body + 14)
    } else if (id === 'data') {
      data = wav.subarray(body, body + Math.min(size, Math.max(0, wav.length - body)))
      break
    }
    offset = body + size + (size % 2)
  }
  if (!data || sampleRate <= 0 || channels <= 0) throw new Error('malformed WAV (fmt/data not found)')
  if (bits !== 16) throw new Error(`unsupported WAV bit depth: ${bits}`)
  const frames = Math.floor(data.length / (2 * channels))
  const samples = new Int16Array(frames)
  if (channels === 1) {
    for (let i = 0; i < frames; i++) samples[i] = data.readInt16LE(i * 2)
  } else {
    // 多chは全chの平均でmono化
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (let c = 0; c < channels; c++) sum += data.readInt16LE((i * channels + c) * 2)
      samples[i] = Math.round(sum / channels)
    }
  }
  return { samples, sampleRate }
}
