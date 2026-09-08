/** Synthetic meeting only. Run on macOS with Apple Intelligence enabled:
 * node --import tsx scripts/verify-minutes-reuse-local.ts
 * Uses a dedicated local helper and emits timing/counts only; no external requests.
 */
import { strict as assert } from 'node:assert'
import { AppleFmClient } from '../src/main/pipeline/appleFm'
import { config } from '../src/main/config'
import { MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import type { Llm } from '../src/main/pipeline/llm'

async function main() {
  const client = new AppleFmClient({ ...config.appleFm, lane: 'minutes-reuse-verification' })
  const actual = client.asOpenAi()
  let calls = 0
  const llm = { local: true, provider: 'apple', fastModel: 'apple-fm', qualityModel: 'apple-fm', label: 'local',
    client: { chat: { completions: { create: (...args: Parameters<typeof actual.chat.completions.create>) => {
      calls++
      return actual.chat.completions.create(...args)
    } } } } } as Llm
  const cache = new MinutesGenerationCache(), store = new ContextStore()
  for (const [i, text] of [
    '新製品の発売は十月とすることで合意しました。',
    '試験期間は二週間です。担当は田中さんです。',
    '予算は百万円に決定しました。来週までに試験計画を提出します。'
  ].entries()) store.addSegment({ id: String(i), text, speaker: 'S1', lang: 'ja', startMs: i * 1000, isFinal: true })
  const start = Date.now()
  try {
    const live = await new LiveMinutesGenerator(llm, store, { cache }).update('ja', 'detailed')
    assert(!JSON.stringify(live).includes('要約できませんでした'), 'native source summary must succeed')
    const liveMs = Date.now() - start, liveCalls = calls
    const saveStart = Date.now()
    const saved = new MinutesGenerator(llm, { cache })
    const markdown = await saved.generate(store.finalSegments(), store.brief, 'ja', 'detailed')
    const saveMs = Date.now() - saveStart
    await saved.generate(store.finalSegments(), store.brief, 'ja', 'detailed')
    assert.equal(calls, liveCalls, 'saving must issue zero additional model requests')
    assert(markdown.includes('十月') || markdown.includes('10月'))
    console.log(JSON.stringify({ syntheticSource: true, nativeModel: true, liveCalls, liveMs, saveMs, additionalSaveCalls: calls - liveCalls, success: true }))
  } finally { client.dispose() }
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
