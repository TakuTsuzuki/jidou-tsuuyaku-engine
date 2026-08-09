import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { SayTts } from './say'

/** TTSプロバイダの生成。OpenAIキーがあればopenai、なければローカルsay(設定項目は廃止) */
export function createTts(): TtsProvider {
  return process.env.OPENAI_API_KEY ? new OpenAiTts() : new SayTts()
}
