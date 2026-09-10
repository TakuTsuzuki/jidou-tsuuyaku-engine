/** Synthetic dialogue only. Real on-device model; output contains no user meeting data. */
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { AppleFmClient } from '../src/main/pipeline/appleFm'
import { config } from '../src/main/config'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import type { Llm } from '../src/main/pipeline/llm'
async function main() {
  const client = new AppleFmClient({ ...config.appleFm, lane: 'live-minutes-quality-verification' })
  const responses: unknown[] = []
  const actual = client.asOpenAi()
  const proxy = { chat: { completions: { create: async (...args: Parameters<typeof actual.chat.completions.create>) => { const response = await actual.chat.completions.create(...args); responses.push(response); return response } } } }
  const llm = { local: true, provider: 'apple', fastModel: 'apple-fm', qualityModel: 'apple-fm', label: 'local', client: proxy } as Llm
  const store = new ContextStore()
  const transcript = [
    ['me', '検索結果にAIが説明を付ける案を検討しています。ただ、まだ採用は決めていません。'],
    ['S1', 'うんうんうんうん。'],
    ['S1', '説明の根拠を示せるかが問題です。来週のレビューで評価例を比較しませんか。'],
    ['me', 'はい。まず評価例を比較しましょう。私が金曜日までに三件の例を準備します。'],
    ['S1', '費用の上限はまだ決まっていません。次回相談しましょう。'],
    ['me', 'うーん。']
  ]
  transcript.forEach(([speaker, text], i) => store.addSegment({ id: String(i), speaker, text, lang: 'ja', startMs: i * 10000, isFinal: true }))
  const started = Date.now()
  try {
    const generator = new LiveMinutesGenerator(llm, store)
    const live = await generator.update('ja', 'standard')
    const concise = await generator.update('ja', 'concise')
    writeFileSync('/tmp/live-minutes-quality-native.json', JSON.stringify({ syntheticSource: true, nativeModel: true, durationMs: Date.now() - started, transcript, responses, live, concise }, null, 2))
    assert.equal(live.unavailableSourceCount, 0, 'all substantive evidence must be summarized')
    assert(live.points.length >= 2, 'discussion and unresolved costs must remain visible')
    assert(!/うん|うーん/.test(live.currentIssue), 'backchannels are not topics')
    assert.equal(live.decisions.length, 0, 'the proposal is not an adopted decision')
    assert(live.actionItems?.some(item => /金曜/.test(item.text) && /三|3/.test(item.text)), 'preserve the explicit preparation task')
    assert(live.openQuestions.some(item => /費用/.test(item.text)), 'preserve unresolved costs')
    assert(!JSON.stringify(live).includes('2025-'), 'no invented absolute deadline')
    console.log(JSON.stringify({ syntheticSource: true, nativeModel: true, durationMs: Date.now() - started, topics: live.points.length, unavailable: live.unavailableSourceCount }))
  } finally { client.dispose() }
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
