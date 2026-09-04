/**
 * Internal speaker IDs are deliberately anonymous and may be uncertain (`S?`).
 * Never expose that implementation sentinel in customer-facing text.
 */
export function displaySpeakerLabel(speaker: string, language: 'ja' | 'en' = 'ja'): string {
  const normalized = speaker.trim()
  if (normalized === 'me') return language === 'ja' ? '自分' : 'Me'
  if (normalized === '' || normalized === 'S?') return language === 'ja' ? '相手' : 'Other'
  const numbered = /^S(\d+)$/.exec(normalized)
  return numbered ? `${language === 'ja' ? '相手' : 'Other'} ${numbered[1]}` : normalized
}
