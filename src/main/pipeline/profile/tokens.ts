import type { SpeakerProfile } from './types'

export const ASCII_CHARS_PER_TOKEN = 4
export const NON_ASCII_CHARS_PER_TOKEN = 1.5

/** R14: API呼び出しなしで使える、保守的な簡易トークン推定。 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let nonAscii = 0

  for (const char of text) {
    if (char.codePointAt(0)! <= 0x7f) ascii += 1
    else nonAscii += 1
  }

  return Math.ceil(ascii / ASCII_CHARS_PER_TOKEN + nonAscii / NON_ASCII_CHARS_PER_TOKEN)
}

/** 注入時と上限計算時で同じ表現を使い、見出し・区切りのコストも数える。 */
export function formatProfilePrompt(p: SpeakerProfile): string {
  const sections: string[] = []

  if (p.glossary.length > 0) {
    sections.push(
      `用語集: ${p.glossary.map(({ term, translation }) => `${term} → ${translation}`).join('、')}`
    )
  }
  if (p.stylePairs.length > 0) {
    sections.push(`スタイル例: ${p.stylePairs.map(({ source, target }) => `${source} → ${target}`).join('、')}`)
  }
  if (p.topics.length > 0) {
    sections.push(`過去トピック: ${p.topics.join('、')}`)
  }

  return sections.join(' / ')
}

/**
 * R14: 古い文脈から順に捨て、注入表現が固定上限へ収まるようにする。
 * 並び順はdistill.tsのマージ順に従う: glossaryは末尾が最新(prev→今回の順で追記)、
 * stylePairs/topicsは先頭が最新(今回→prevの順で前置)。したがって削る側はglossaryだけ先頭。
 */
export function capProfile(p: SpeakerProfile, maxTokens: number): SpeakerProfile {
  // term重複は後勝ち(最新の訳語を残す)。言語ペア別のキーは持たない(S2-11が注入時に文字体系で絞る)
  const seenTerms = new Set<string>()
  const glossary = [...p.glossary]
    .reverse()
    .filter(({ term }) => {
      if (seenTerms.has(term)) return false
      seenTerms.add(term)
      return true
    })
    .reverse()
    .map((entry) => ({ ...entry }))

  const capped: SpeakerProfile = {
    glossary,
    stylePairs: p.stylePairs.map((pair) => ({ ...pair })),
    topics: [...p.topics],
    updatedAt: p.updatedAt
  }
  const limit = maxTokens === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : Number.isFinite(maxTokens)
      ? Math.max(0, Math.floor(maxTokens))
      : 0

  while (estimateTokens(formatProfilePrompt(capped)) > limit) {
    if (capped.topics.length > 0) {
      capped.topics.pop()
    } else if (capped.stylePairs.length > 0) {
      capped.stylePairs.pop()
    } else if (capped.glossary.length > 0) {
      capped.glossary.shift()
    } else {
      break
    }
  }

  return capped
}
