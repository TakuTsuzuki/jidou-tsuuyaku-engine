import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
/**
 * Internal speaker IDs are deliberately anonymous and may be uncertain (`S?`).
 * Never expose that implementation sentinel in customer-facing text.
 */
export function displaySpeakerLabel(speaker: string, language: UiLanguage = 'ja'): string {
  const normalized = speaker.trim()
  if (normalized === 'me') return uiText(language, '自分', 'Me')
  if (normalized === '' || normalized === 'S?') return uiText(language, '相手', 'Other')
  const numbered = /^S(\d+)$/.exec(normalized)
  return numbered ? `${uiText(language, '相手', 'Other')} ${numbered[1]}` : normalized
}
