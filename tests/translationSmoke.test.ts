import { describe, expect, it, vi } from 'vitest'
import type { Llm } from '../src/main/pipeline/llm'
import { checkTranslations } from '../scripts/test-translate-local'
import { matchesBudgetReviewFixture } from '../scripts/e2e/translation-fixture'

describe('S2/S20 translation smoke acceptance', () => {
  it.each([
    ['ja', '四半期の予算レビューは来週金曜日に予定されています。'],
    ['ja', '来週の金曜に予算を見直します。'],
    ['en', 'We will review the budget next Friday.'],
    ['en', 'The budget review is scheduled for next Friday.']
  ] as const)('accepts a %s paraphrase preserving the fixture facts', (lang, text) => {
    expect(matchesBudgetReviewFixture(text, lang)).toBe(true)
  })

  it.each([
    ['ja', undefined], ['ja', '  '], ['ja', '???'],
    ['ja', 'We will review the budget next Friday.'],
    ['ja', 'I cannot translate this.'], ['ja', '翻訳できません。'],
    ['ja', '来週金曜に予算をレビューしません。'],
    ['ja', '来週金曜の予算レビューは中止です。'],
    ['ja', '今週金曜日に予算をレビューします。'],
    ['ja', '来週月曜日に予算をレビューします。'],
    ['en', '来週金曜に予算をレビューします。'],
    ['en', 'We will not review the budget next Friday.'],
    ['en', 'The budget review next Friday is cancelled.'],
    ['en', 'The budget review is next Monday.'],
    ['en', "We will review Friday's budget next Monday."],
    ['en', 'The budget review was last Friday.']
  ] as const)('rejects an invalid %s fixture translation: %s', (lang, text) => {
    expect(matchesBudgetReviewFixture(text, lang)).toBe(false)
  })

  function provider(outputs: string[]) {
    const create = vi.fn(async () => (async function* () {
      yield { choices: [{ delta: { content: outputs.shift() ?? '' } }] }
    })())
    return { label: 'smoke-fixture', fastModel: 'fixture', client: { chat: { completions: { create } } } } as unknown as Llm
  }

  it('runs both real adapter directions with a synthetic provider', async () => {
    await expect(checkTranslations(provider([
      '来週の金曜日に予算をレビューします。', 'We will review the budget next Friday.'
    ]))).resolves.toBeUndefined()
  })

  it.each([
    ['', 'We will review the budget next Friday.'],
    ['来週の金曜日に予算をレビューします。', ''],
    ['来週の金曜日に予算をレビューしません。', 'We will review the budget next Friday.']
  ])('fails the smoke when either direction is empty or contradicts the fixture', async (ja, en) => {
    await expect(checkTranslations(provider([ja, en]))).rejects.toThrow(/translation fixture failed/)
  })
})
