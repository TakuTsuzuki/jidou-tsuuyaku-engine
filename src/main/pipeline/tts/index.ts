import type { ProcessingMode } from '@shared/types'
import { config } from '../../config'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { AppleTts } from './appleTts'

/**
 * S30-4: ローカルTTSはApple AVSpeech一本(導入済み最良声を使用)。
 * 旧Kokoro/sayレーンは削除(復元はgit履歴参照)。高品質にしたい場合は
 * OS設定からenhanced/premium声を導入する(セットアップ画面が案内)。
 */
export function createLocalTts(): TtsProvider {
  return new AppleTts(config.appleTts)
}

export function createTts(mode: ProcessingMode = 'cloud'): TtsProvider {
  if (mode === 'local') return createLocalTts()
  return process.env.OPENAI_API_KEY ? new OpenAiTts() : createLocalTts()
}
