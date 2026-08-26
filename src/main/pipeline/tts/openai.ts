import OpenAI from 'openai'
import { config } from '../../config'
import type { TtsOptions, TtsProvider } from './TtsProvider'
import { getOpenAiApiKey } from '../../credentials'

/** OpenAI TTS。キー設定時の既定(モデル・声は config.tts.openai に集約) */
export class OpenAiTts implements TtsProvider {
  readonly name = 'openai'
  private client: OpenAI
  private aborter: AbortController | null = null

  constructor(apiKey: string = getOpenAiApiKey() ?? '') {
    this.client = new OpenAI({ apiKey })
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    this.aborter = new AbortController()
    const res = await this.client.audio.speech.create(
      {
        model: config.tts.openai.model,
        voice: opts?.voiceId ?? config.tts.openai.voice,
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
