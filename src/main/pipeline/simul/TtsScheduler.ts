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
  private stream: TtsStream | null = null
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
      this.ensureStream().append(this.pending)
      this.pending = ''
      this.pendingSinceMs = null
    }
    if (this.stream) {
      this.stream.flush()
      this.stream = null // onDone/onErrorはstreamCbが受ける。次発話は新ストリーム
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearTimer()
    this.pending = ''
    this.stream?.cancel()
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
      this.ensureStream().append(emit)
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

  private ensureStream(): TtsStream {
    if (!this.stream) {
      this.stream = this.provider.openStream(
        { lang: this.lang, voice: this.voice, sampleRate: 24000 },
        this.streamCb
      )
    }
    return this.stream
  }
}
