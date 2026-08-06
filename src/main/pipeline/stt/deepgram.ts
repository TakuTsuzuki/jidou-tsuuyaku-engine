import WebSocket from 'ws'
import type { SttProvider, SttSession, SttSessionOptions } from './SttProvider'

/**
 * Deepgram Flux ストリーミングSTT(クラウド代替。DEEPGRAM_API_KEY設定時に選択可)。
 * 強み: 意味ベースのend-of-turn検出。ローカルwhisperの無音ベース検出より区切りが自然。
 */
export class DeepgramStt implements SttProvider {
  readonly name = 'deepgram'

  constructor(
    private model: string,
    private apiKey: string = process.env.DEEPGRAM_API_KEY ?? ''
  ) {}

  async start(opts: SttSessionOptions): Promise<SttSession> {
    if (!this.apiKey) throw new Error('DEEPGRAM_API_KEY is not set')
    const url =
      `wss://api.deepgram.com/v2/listen?model=${encodeURIComponent(this.model)}` +
      `&encoding=linear16&sample_rate=${opts.sampleRate}`
    const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` } })

    let seq = 0
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString())
        if (msg.type !== 'TurnInfo') return
        const text: string = msg.transcript ?? ''
        if (!text) return
        const isFinal = msg.event === 'EndOfTurn'
        opts.onEvent({
          utteranceId: `dg-${seq}`,
          text,
          isFinal,
          startMs: Math.round((msg.audio_window_start ?? 0) * 1000),
          endMs: isFinal ? Math.round((msg.audio_window_end ?? 0) * 1000) : undefined,
          speaker: 'S1'
        })
        if (isFinal) seq++
      } catch (err) {
        opts.onError(err as Error)
      }
    })
    ws.on('error', (err) => opts.onError(err))

    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })

    return {
      sendAudio(pcm16: Buffer): void {
        if (ws.readyState === WebSocket.OPEN) ws.send(pcm16)
      },
      async close(): Promise<void> {
        ws.close()
      }
    }
  }
}
