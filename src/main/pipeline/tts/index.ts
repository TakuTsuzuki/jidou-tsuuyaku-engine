import type { UserSettings } from '@shared/types'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { SayTts } from './say'

/** TTSプロバイダの生成。auto: OpenAIキーがあればopenai、なければローカルsay */
export function createTts(settings: Pick<UserSettings, 'ttsProvider'>): TtsProvider {
  const p = settings.ttsProvider
  if (p === 'openai' || (p === 'auto' && process.env.OPENAI_API_KEY)) return new OpenAiTts()
  return new SayTts()
}
