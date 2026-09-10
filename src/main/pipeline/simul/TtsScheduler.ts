import type { Lang } from '@shared/types'
import { chunkForTts } from '@shared/simul/sentenceChunk'
import type {
  StreamingTtsProvider,
  TtsStream,
  TtsStreamCallbacks
} from '../tts/StreamingTtsProvider'

/**
 * S16-3配線: dstCommittedの増分をchunkForTtsで切り出してTtsStreamへappendする。
 * 発話finalize時にflush(残り全量emit+ストリーム終端)。ストリームは発話単位に開く
 * (Cartesia contexts=1発話1contextでprosody連続、発話間は独立)。
 */

export interface TtsSchedulerConfig {
  minChunkChars: number
  maxChunkWaitMs: number
}

export class TtsScheduler {
  private stream: { handle: TtsStream; flushed: boolean } | null = null
  private writes: Array<{ text: string; lang: Lang } | null> = []
  private pending = ''
  private pendingSinceMs: number | null = null
  private waitTimer: ReturnType<typeof setTimeout> | null = null
  private lang: Lang
  private readonly voice: string | undefined
  private closed = false

  constructor(
    private provider: StreamingTtsProvider,
    opts: { lang: Lang; voice?: string },
    private cfg: TtsSchedulerConfig,
    private streamCb: TtsStreamCallbacks,
    private now: () => number = () => Date.now()
  ) {
    this.lang = opts.lang
    this.voice = opts.voice
  }

  /** 次に開くストリームから反映される(発話途中の切替はしない) */
  setLang(lang: Lang): void {
    this.lang = lang
  }

  /** dstCommittedの増分を受ける */
  push(delta: string): void {
    if (this.closed || delta === '') return
    if (this.pending === '') this.pendingSinceMs = this.now()
    this.pending += delta
    this.evaluate()
  }

  /** 発話確定: 残り全量をemitしてストリームを畳む */
  finalizeUtterance(): void {
    if (this.closed) return
    this.clearTimer()
    if (this.pending !== '') {
      this.append(this.pending)
      this.pending = ''
      this.pendingSinceMs = null
    }
    this.writes.push(null)
    this.drainWrites()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearTimer()
    this.pending = ''
    this.writes = []
    this.stream?.handle.cancel()
    this.stream = null
  }

  private evaluate(): void {
    if (this.closed || this.pending === '') return
    const sincePendingMs = this.pendingSinceMs === null ? 0 : this.now() - this.pendingSinceMs
    const { emit, rest } = chunkForTts(this.pending, {
      minChars: this.cfg.minChunkChars,
      sincePendingMs,
      maxWaitMs: this.cfg.maxChunkWaitMs
    })
    if (emit !== '') {
      this.append(emit)
      this.pending = rest
      this.pendingSinceMs = rest === '' ? null : this.now()
    }
    this.clearTimer()
    if (this.pending !== '') {
      // 境界が来ないままmaxWaitを超えたら強制emitするための再評価タイマ
      const remain = Math.max(0, this.cfg.maxChunkWaitMs - (this.now() - (this.pendingSinceMs ?? this.now())))
      this.waitTimer = setTimeout(() => {
        this.waitTimer = null
        this.evaluate()
      }, remain + 1)
    }
  }

  private clearTimer(): void {
    if (this.waitTimer) {
      clearTimeout(this.waitTimer)
      this.waitTimer = null
    }
  }

  private append(text: string): void {
    this.writes.push({ text, lang: this.lang })
    this.drainWrites()
  }

  /** flush seals input; only onDone releases the stream and admits the next utterance. */
  private drainWrites(): void {
    while (!this.closed && this.writes.length > 0) {
      if (this.stream?.flushed) return
      const write = this.writes.shift()!
      if (write === null) {
        if (this.stream) {
          this.stream.flushed = true
          this.stream.handle.flush()
        }
      } else {
        this.ensureStream(write.lang).append(write.text)
      }
    }
  }

  private ensureStream(lang: Lang): TtsStream {
    if (!this.stream) {
      const owned = {
        flushed: false,
        handle: this.provider.openStream(
          { lang, voice: this.voice, sampleRate: 24000 },
          {
            onAudio: (pcm) => {
              if (!this.closed && this.stream === owned) this.streamCb.onAudio(pcm)
            },
            onError: (error) => {
              if (!this.closed && this.stream === owned) this.streamCb.onError(error)
            },
            onDone: () => {
              if (this.closed || this.stream !== owned) return
              this.stream = null
              this.streamCb.onDone()
              this.drainWrites()
            }
          }
        )
      }
      this.stream = owned
    }
    return this.stream.handle
  }
}
