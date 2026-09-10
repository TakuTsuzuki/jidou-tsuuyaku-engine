// A small acceptance oracle for these two synthetic sentences, not a general translation scorer.
export const budgetReviewFixtures = [
  { text: 'The quarterly budget review is scheduled for next Friday', targetLang: 'ja' },
  { text: '来週の金曜日に予算のレビューを行います', targetLang: 'en' }
] as const

export function matchesBudgetReviewFixture(text: string | undefined, lang: 'ja' | 'en'): boolean {
  if (!text?.trim()) return false
  if (lang === 'ja') {
    return /予算/u.test(text) && /レビュー|見直|検討|確認|審査/u.test(text) &&
      /(?:来週|次の週)(?:の)?金曜/u.test(text) &&
      !/ません|しない|行わない|中止|延期|できない|できず|拒否/u.test(text)
  }
  return /\bbudget\b/iu.test(text) && /\breview\b/iu.test(text) &&
    /\bnext\s+friday\b|\bfriday(?:\s+of)?\s+next\s+week\b/iu.test(text) &&
    !/\b(no|not|never|cannot|can't|won't|unable|refuse|cancelled|canceled|postponed)\b/iu.test(text)
}
