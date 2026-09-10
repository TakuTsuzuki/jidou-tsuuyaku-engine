import WebSocket from 'ws'
import type { Lang } from '@shared/types'
import { config } from '../../config'
import type {
  StreamingTtsOptions,
  StreamingTtsProvider,
  TtsStream,
  TtsStreamCallbacks
} from './StreamingTtsProvider'

/**
 * S16-4: Cartesia Sonic WebSocket TTS(第一候補)。
 * contexts機構(同一context_idへcontinue=trueでテキスト追記)でprosody連続の
 * ストリーミング合成を行う。出力はraw PCM16 24kHz(リサンプル不要)。
 *
 * 注意: ネットワーク仕様(メッセージスキーマ)は変わっている可能性があるため
 * best-effort実装。接続失敗・プロトコルエラーはonErrorへ上げ、縮退(OpenAI等への
 * 切替)は上位=SimulSessionが行う。Cartesia固有の型はこのファイルに閉じる。
 */

/** Cartesiaの言語コード(Lang→)。R23: 対応言語の追加はここと@shared/typesのみ */
const CARTESIA_LANG: Record<Lang, string> = {
  en: 'en', ja: 'ja', zh: 'zh', ko: 'ko', es: 'es', fr: 'fr', de: 'de', pt: 'pt',
  hi: 'hi', id: 'id', vi: 'vi', ar: 'ar'
}

interface CartesiaResponse {
  type?: string
  data?: string
  context_id?: string
  error?: string
  done?: boolean
}

export class CartesiaStreamTts implements StreamingTtsProvider {
  readonly name = 'cartesia'

  constructor(private apiKey: string = process.env.CARTESIA_API_KEY ?? '') {}

  openStream(opts: StreamingTtsOptions, cb: TtsStreamCallbacks): TtsStream {
    return new CartesiaTtsStream(this.apiKey, opts, cb)
  }
}

let contextSeq = 0

class CartesiaTtsStream implements TtsStream {
  private ws: WebSocket
  private open = false
  private queue: string[] = []
  private flushed = false
  private cancelled = false
  private failed = false
  private doneNotified = false
  private readonly contextId = `simul-${Date.now()}-${contextSeq++}`

  constructor(
    apiKey: string,
    private opts: StreamingTtsOptions,
    private cb: TtsStreamCallbacks
  ) {
    const { url, version } = config.speak.simul.tts.cartesia
    this.ws = new WebSocket(url, {
      headers: { 'X-API-Key': apiKey, 'Cartesia-Version': version }
    })
    this.ws.on('open', () => {
      if (this.cancelled || this.failed || this.doneNotified) return
      this.open = true
      for (const text of this.queue) this.send(text, true)
      this.queue = []
      if (this.flushed) this.send('', false)
    })
    this.ws.on('message', (data) => {
      if (this.cancelled || this.failed || this.doneNotified) return
      let msg: CartesiaResponse
      try {
        msg = JSON.parse(String(data)) as CartesiaResponse
      } catch {
        return // 未知のバイナリ/壊れたJSONはセッションを止めない
      }
      if (msg.type === 'chunk' && typeof msg.data === 'string') {
        const pcm = Buffer.from(msg.data, 'base64')
        if (pcm.length > 0) this.cb.onAudio(pcm)
      } else if (msg.type === 'done' || msg.done === true) {
        this.notifyDone()
      } else if (msg.type === 'error') {
        this.fail(new Error(msg.error ?? 'cartesia error'))
      }
    })
    this.ws.on('error', (err) => this.fail(err))
    this.ws.on('close', () => {
      this.fail(new Error('cartesia websocket closed before synthesis completed'))
    })
  }

  append(text: string): void {
    if (this.cancelled || this.flushed || this.failed || this.doneNotified) return
    if (text.trim() === '') return
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.send(text, true)
    else this.queue.push(text)
  }

  flush(): void {
    if (this.cancelled || this.flushed) return
    this.flushed = true
    // continue=falseの空transcriptがcontextの終端(残りを合成しdoneが返る)
    if (this.failed) this.notifyDone()
    else if (this.open && this.ws.readyState === WebSocket.OPEN) this.send('', false)
    else if (this.ws.readyState === WebSocket.CLOSED) this.notifyDone()
  }

  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.queue = []
    try {
      if (this.open && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ context_id: this.contextId, cancel: true }))
      }
      this.ws.close()
    } catch {
      // already closed
    }
  }

  private fail(error: Error): void {
    if (this.cancelled || this.failed || this.doneNotified) return
    this.failed = true
    this.queue = []
    this.cb.onError(error)
    try { this.ws.close() } catch { /* already closed */ }
    // onDone acknowledges sealed input, including a failed context. Before
    // flush, keep the failed utterance closed to text and late audio.
    if (this.flushed && !this.cancelled) this.notifyDone()
  }

  private notifyDone(): void {
    if (this.doneNotified) return
    this.doneNotified = true
    this.cb.onDone()
    try {
      this.ws.close()
    } catch {
      // already closed
    }
  }

  private send(transcript: string, cont: boolean): void {
    const { model, voiceId } = config.speak.simul.tts.cartesia
    this.ws.send(
      JSON.stringify({
        model_id: model,
        transcript,
        voice: { mode: 'id', id: this.opts.voice ?? voiceId },
        language: CARTESIA_LANG[this.opts.lang],
        context_id: this.contextId,
        continue: cont,
        output_format: {
          container: 'raw',
          encoding: 'pcm_s16le',
          sample_rate: this.opts.sampleRate
        }
      })
    )
  }
}
