import type { ProcessingMode } from '@shared/types'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { SayTts } from './say'

/** S20-5: localは常にsay。cloudは既存のOpenAIキー有無による選択を維持する。 */
export function createTts(mode: ProcessingMode = 'cloud'): TtsProvider {
  if (mode === 'local') return new SayTts()
  return process.env.OPENAI_API_KEY ? new OpenAiTts() : new SayTts()
}
