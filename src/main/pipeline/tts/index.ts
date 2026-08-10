import type { ProcessingMode } from '@shared/types'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { createKokoroTts, kokoroModelReady } from './kokoro'
import { SayTts } from './say'

/** S20-6: localはKokoro優先・資産不足時say。cloudの既存選択は維持する。 */
export function createTts(mode: ProcessingMode = 'cloud'): TtsProvider {
  if (mode === 'local') return kokoroModelReady() ? createKokoroTts() : new SayTts()
  return process.env.OPENAI_API_KEY ? new OpenAiTts() : new SayTts()
}
