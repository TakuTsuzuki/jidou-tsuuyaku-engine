import { chunkForTts } from '@shared/simul/sentenceChunk'
import { config } from '../../config'
import { SayTts } from './say'
import type { TtsProvider } from './TtsProvider'
import type {
  StreamingTtsOptions,
  StreamingTtsProvider,
  TtsStream,
  TtsStreamCallbacks
} from './StreamingTtsProvider'
import { wavToPcm24k } from './openaiStream'

export interface SayStreamChunkConfig {
  minChunkChars: number
  maxChunkWaitMs: number
}

/** S20-5: say疑似ストリーミングで使う、状態を持つ文分割の純ロジック。 */
export class SayStreamTextBuffer {
  private pending = ''
  private pendingSinceMs: number | null = null

  constructor(private readonly cfg: SayStreamChunkConfig) {}

  append(text: string, nowMs: number): string[] {
    if (text === '') return []
    if (this.pending === '') this.pendingSinceMs = nowMs
    this.pending += text
    return this.drain(nowMs)
  }

  due(nowMs: number): string[] {
    return this.drain(nowMs)
  }

  flush(): string[] {
    if (this.pending === '') return []
    const out = this.pending
    this.pending = ''
    this.pendingSinceMs = null
    return [out]
  }

  waitMs(nowMs: number): number | null {
    if (this.pendingSinceMs === null) return null
    return Math.max(0, this.cfg.maxChunkWaitMs - (nowMs - this.pendingSinceMs))
  }

  private drain(nowMs: number): string[] {
    if (this.pending === '') return []
    const { emit, rest } = chunkForTts(this.pending, {
      minChars: this.cfg.minChunkChars,
      sincePendingMs: this.pendingSinceMs === null ? 0 : nowMs - this.pendingSinceMs,
      maxWaitMs: this.cfg.maxChunkWaitMs
    })
    if (emit === '') return []
    this.pending = rest
    this.pendingSinceMs = rest === '' ? null : nowMs
    return [emit]
  }
}

/** S20-4/S20-5: macOS sayを文単位で直列合成し、24kHz PCM16として流す。 */
export class SayStreamTts implements StreamingTtsProvider {
  readonly name: string

  constructor(
    private readonly tts: TtsProvider = new SayTts(),
    private readonly chunkCfg: SayStreamChunkConfig = config.speak.simul.tts
  ) {
    this.name = `${tts.name}-stream`
  }

  openStream(opts: StreamingTtsOptions, cb: TtsStreamCallbacks): TtsStream {
    return new SayTtsStream(this.tts, this.chunkCfg, opts, cb)
  }
}

class SayTtsStream implements TtsStream {
  private readonly buffer: SayStreamTextBuffer
  private queue: string[] = []
  private pumping = false
  private flushed = false
  private cancelled = false
  private waitTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly tts: TtsProvider,
    cfg: SayStreamChunkConfig,
    private readonly opts: StreamingTtsOptions,
    private readonly cb: TtsStreamCallbacks
  ) {
    this.buffer = new SayStreamTextBuffer(cfg)
  }

  append(text: string): void {
    if (this.cancelled || this.flushed || text.trim() === '') return
    this.enqueue(this.buffer.append(text, Date.now()))
    this.armWait()
  }

  flush(): void {
    if (this.cancelled || this.flushed) return
    this.flushed = true
    this.clearWait()
    this.enqueue(this.buffer.flush())
    if (!this.pumping && this.queue.length === 0) this.cb.onDone()
  }

  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.clearWait()
    this.queue = []
    this.tts.cancel()
  }

  private enqueue(chunks: string[]): void {
    if (chunks.length === 0) return
    this.queue.push(...chunks)
    void this.pump()
  }

  private armWait(): void {
    this.clearWait()
    const waitMs = this.buffer.waitMs(Date.now())
    if (waitMs === null) return
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null
      this.enqueue(this.buffer.due(Date.now()))
      this.armWait()
    }, waitMs + 1)
  }

  private clearWait(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer)
    this.waitTimer = null
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.queue.length > 0 && !this.cancelled) {
        const text = this.queue.shift() as string
        try {
          const wav = await this.tts.synthesize(text, {
            lang: this.opts.lang,
            voiceId: this.opts.voice
          })
          if (this.cancelled) return
          const pcm = wavToPcm24k(wav, this.opts.sampleRate)
          if (pcm.length > 0) this.cb.onAudio(pcm)
        } catch (err) {
          if (!this.cancelled) this.cb.onError(err as Error)
        }
      }
    } finally {
      this.pumping = false
      if (this.flushed && !this.cancelled && this.queue.length === 0) this.cb.onDone()
    }
  }
}
