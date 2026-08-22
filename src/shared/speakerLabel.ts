/**
 * Internal speaker IDs are deliberately anonymous and may be uncertain (`S?`).
 * Never expose that implementation sentinel in customer-facing text.
 */
export function displaySpeakerLabel(speaker: string): string {
  const normalized = speaker.trim()
  if (normalized === 'me') return '自分'
  if (normalized === '' || normalized === 'S?') return '相手'
  const numbered = /^S(\d+)$/.exec(normalized)
  return numbered ? `相手 ${numbered[1]}` : normalized
}
