import { capProfile, estimateTokens, formatProfilePrompt } from './tokens'
import type { SpeakerProfile } from './types'

/** R14/V7: 蒸留済みプロファイルから、上限付きのプロンプト断片を作る。 */
export function profilePromptSection(p: SpeakerProfile, maxTokens: number): string {
  const section = formatProfilePrompt(capProfile(p, maxTokens))
  return estimateTokens(section) <= maxTokens ? section : ''
}
