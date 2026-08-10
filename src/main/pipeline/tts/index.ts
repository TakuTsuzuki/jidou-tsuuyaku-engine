import type { ProcessingMode } from '@shared/types'
import { config } from '../../config'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { AppleTts, LocalTtsRouter } from './appleTts'
import { createKokoroTts, kokoroModelReady } from './kokoro'
import { SayTts } from './say'

/**
 * S20-6/S27-10: localはApple声(enhanced以上導入時)→Kokoro→sayの優先順。
 * cloudの既存選択は維持する。
 */
export function createLocalTts(): TtsProvider {
  const fallback = kokoroModelReady() ? createKokoroTts() : new SayTts()
  return new LocalTtsRouter(new AppleTts(config.appleTts), fallback, config.appleTts)
}

export function createTts(mode: ProcessingMode = 'cloud'): TtsProvider {
  if (mode === 'local') return createLocalTts()
  return process.env.OPENAI_API_KEY ? new OpenAiTts() : new SayTts()
}
