/**
 * 翻訳のスモークテスト(S2-3)。実行: npm run test:translate
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import type { Llm } from '../src/main/pipeline/llm'
import { LlmTranslator } from '../src/main/pipeline/translate/openai'
import { budgetReviewFixtures, matchesBudgetReviewFixture } from './e2e/translation-fixture'

export async function checkTranslations(llm: Llm): Promise<void> {
  console.log('LLM:', llm.label)
  const tr = new LlmTranslator(llm)
  for (const fixture of budgetReviewFixtures) {
    const started = Date.now()
    let translated = ''
    for await (const delta of tr.translateStream({ ...fixture, mode: 'subtitle', context: '' })) {
      translated += delta
    }
    console.log(`→${fixture.targetLang} (${Date.now() - started}ms):`, translated.trim())
    assert(matchesBudgetReviewFixture(translated, fixture.targetLang),
      `${fixture.targetLang} translation fixture failed: expected budget review next Friday without negation`)
  }
}

async function main(): Promise<void> {
  const { getLlm } = await import('../src/main/pipeline/llm')
  const llm = await getLlm('subtitle')
  assert(llm, 'LLM: none detected')
  await checkTranslations(llm)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().then(() => process.exit(0)).catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
}
