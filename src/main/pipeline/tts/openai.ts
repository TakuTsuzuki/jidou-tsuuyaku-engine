import OpenAI from 'openai'
import type { TtsOptions, TtsProvider } from './TtsProvider'

/** OpenAI TTS(gpt-4o-mini-tts)。キー設定時の既定 */
export class OpenAiTts implements TtsProvider {
  readonly name = 'openai'
  private client: OpenAI
  private aborter: AbortController | null = null

  constructor(apiKey: string = process.env.OPENAI_API_KEY ?? '') {
    this.client = new OpenAI({ apiKey })
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    this.aborter = new AbortController()
    const res = await this.client.audio.speech.create(
      {
        model: 'gpt-4o-mini-tts',
        voice: (opts?.voiceId as 'alloy') || 'alloy',
        input: text,
        response_format: 'wav'
      },
      { signal: this.aborter.signal }
    )
    return Buffer.from(await res.arrayBuffer())
  }

  cancel(): void {
    this.aborter?.abort()
  }
}
