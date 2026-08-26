import type { ProcessingMode } from '@shared/types'
import { getTtsLane, type AppleTtsLane } from '../../helperProcesses'
import type { TtsProvider } from './TtsProvider'
import { OpenAiTts } from './openai'
import { getOpenAiApiKey } from '../../credentials'

/**
 * S30-4: ローカルTTSはApple AVSpeech一本(導入済み最良声を使用)。
 * 旧Kokoro/sayレーンは削除(復元はgit履歴参照)。高品質にしたい場合は
 * OS設定からenhanced/premium声を導入する(セットアップ画面が案内)。
 * S33-2: Appleプロセスの取得は単一マネージャ経由でlane必須(speak=逐次 / live=同時)。
 * レーン別プロセスは登録簿が保証し、逐次と同時が互いを待たせない(CORE-1)。
 */
export function createLocalTts(lane: AppleTtsLane): TtsProvider {
  return getTtsLane(lane)
}

export function createTts(lane: AppleTtsLane, mode: ProcessingMode): TtsProvider {
  if (mode === 'local') return createLocalTts(lane)
  return getOpenAiApiKey() ? new OpenAiTts() : createLocalTts(lane)
}
