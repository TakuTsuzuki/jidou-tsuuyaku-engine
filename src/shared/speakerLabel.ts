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

/**
 * 話者が特定できないときの内部 sentinel。顧客向けの文には**出さない**
 * (owner 2026-09-17:「S? という表記は意味不明で、システムが壊れている不安を与える」)。
 */
export function isUnknownSpeaker(speaker: string): boolean {
  const normalized = speaker.trim()
  return normalized === '' || normalized === 'S?'
}

/**
 * LLM が生成した本文へ内部 ID が混ざっても顧客へ出さないための後処理。
 * 行頭の `S?:` / `S1:` / `me:` は落とし、文中の ID は表示名へ置き換える。
 */
export function humanizeSpeakerTokens(text: string, language: UiLanguage = 'ja'): string {
  return text
    .replace(/(^|\n)\s*S\?\s*[:：]\s*/gu, '$1')
    .replace(/(^|[\s(（「])me\s*[:：]\s*/giu, (_match, lead: string) => `${lead}${displaySpeakerLabel('me', language)}: `)
    .replace(/(^|[\s(（「])S(\d+)\s*[:：]\s*/gu, (_match, lead: string, index: string) => `${lead}${displaySpeakerLabel(`S${index}`, language)}: `)
    .replace(/(^|[\s(（「])S\?(?=[\s)）」。、,.]|$)/gu, '$1')
    .replace(/[ \t]{2,}/gu, ' ')
    .trimEnd()
}

