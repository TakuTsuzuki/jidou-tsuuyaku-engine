import { uiText } from '@shared/uiLanguage'
import type { Lang, UiLanguage } from '@shared/types'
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
 * S5-3c: 議事録の LLM へ渡す話者名。内部 ID を渡すと LLM は `S?` を人名として本文に書く
 * (owner 2026-09-28「S? が永久に出てくる」)。日本語の議事録は日本語、それ以外は英語の表示名にする。
 */
export function minutesSpeakerLabel(speaker: string, lang: Lang): string {
  return displaySpeakerLabel(speaker, lang === 'ja' ? 'ja' : 'en')
}

const compactLabel = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase()

/** LLM が表示名(「相手 1」「自分」)で返した帰属を内部 ID へ戻す。該当が無ければそのまま返す */
export function speakerForLabel(candidate: string, speakers: Iterable<string>): string {
  const wanted = compactLabel(candidate)
  for (const speaker of speakers) {
    if ([displaySpeakerLabel(speaker, 'ja'), displaySpeakerLabel(speaker, 'en')].some((label) => compactLabel(label) === wanted)) return speaker
  }
  return candidate
}

/** 内部 ID か表示名そのもの(人の名前ではない)。参加者名や推定帰属として採らない */
export function isSpeakerPlaceholder(candidate: string): boolean {
  return /^(?:me|S[?？]|S\d+|自分|相手\s*\d*|other\s*\d*)$/iu.test(candidate.normalize('NFKC').trim())
}

/**
 * S5-3c: 議事録の出口の関門。LLM が本文に書いた `S?` / `S？` を表示名(「相手」)へ置き換える。
 * `S?` は発話の本文には現れない内部値なので、置き換えても原文の語を壊さない。
 */
export function replaceUnknownSpeakerSentinel(text: string, lang: Lang): string {
  // 「S? は」の空白は ID を語として区切るためのもの。日本語の文字が続くなら詰める(「相手は」)
  return text.replace(/(^|[^A-Za-z0-9])S[?？](?:[ \t　]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。]))?/gu,
    (_match, lead: string) => `${lead}${minutesSpeakerLabel('S?', lang)}`)
}

