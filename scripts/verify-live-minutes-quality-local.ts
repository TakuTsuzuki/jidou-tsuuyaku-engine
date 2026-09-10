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
  const revisit = process.argv.includes('--revisit')
  const transcript = revisit ? [
    ['me', '新製品の公開日は十月一日とすることで全員合意しました。予算の上限は百万円のままです。'],
    ['S1', '運用監視の担当は田中さんです。障害の通知先を整理し、連絡が取れない場合の代行者を来週までに決めてください。通知条件は試験環境で確認します。'],
    ['me', '利用者向けの説明資料は佐藤さんが準備します。初回の接続手順と会議後に記録を開く手順を分けてください。資料を読んだだけで操作できるかを実際に試します。'],
    ['S1', '保存先の案内についてはまだ決めていません。利用者が保存先を見失わないよう、会議終了画面と設定画面のどちらに案内を出すかを次回比較します。'],
    ['me', '問い合わせ対応では、担当者が同じ質問に何度も回答しています。よくある質問を整理する案がありますが、公開範囲と更新の責任者は未定です。顧客名は例文に入れないでください。'],
    ['S1', '試験の結果について共有します。接続が切れた後の復旧は成功しました。端末を再起動した後の保存先の表示は、まだ確認できていません。追加試験を田中さんへ依頼します。'],
    ['me', '監査の日程が変わりました。先ほど合意した十月一日公開は撤回します。監査が終わるまで公開日は未定とします。予算の百万円は変更しません。'],
    ['S1', '承知しました。公開日は未定です。田中さんが金曜日までに試験結果を共有してください。公開可否は監査結果を見て次回判断しましょう。']
  ] : [
    ['me', '検索結果にAIが説明を付ける案を検討しています。ただ、まだ採用は決めていません。'],
    ['S1', 'うんうんうんうん。'],
    ['S1', '説明の根拠を示せるかが問題です。来週のレビューで評価例を比較しませんか。'],
    ['me', 'はい。まず評価例を比較しましょう。私が金曜日までに三件の例を準備します。'],
    ['S1', '費用の上限はまだ決まっていません。次回相談しましょう。'],
    ['me', 'うーん。']
  ]
  transcript.forEach(([speaker, text], i) => store.addSegment({ id: String(i), speaker, text, lang: 'ja', startMs: i * (revisit ? 5 * 60_000 : 10_000), isFinal: true }))
  const started = Date.now()
  try {
    const generator = new LiveMinutesGenerator(llm, store, revisit ? { sourceChunkMaxChars: 500, sourceChunkMaxTokens: 250 } : {})
    const live = await generator.update('ja', 'standard')
    const concise = await generator.update('ja', 'concise')
    writeFileSync(revisit ? '/tmp/live-minutes-revisit-native.json' : '/tmp/live-minutes-quality-native.json', JSON.stringify({ syntheticSource: true, nativeModel: true, durationMs: Date.now() - started, transcript, responses, live, concise }, null, 2))
    if (revisit) {
      assert(responses.length >= 2, 'exercise multiple source chunks')
      assert(live.points.some(point => /撤回|未定/.test(point.text)), 'show the later withdrawal')
      assert(!live.decisions.some(item => /十月|10月/.test(item.text) && !/撤回|取り消|未定/.test(item.text)), 'withdrawn launch date must not remain an active decision')
      assert(live.decisions.some(item => /百万円|100万円/.test(item.text)), 'unchanged budget must remain a decision')
      assert(live.openQuestions.some(item => /保存先/.test(item.text)), 'unrelated unresolved storage question must remain')
      assert(live.openQuestions.some(item => /公開範囲|責任者/.test(item.text)), 'unrelated unresolved FAQ scope and ownership must remain')
      console.log(JSON.stringify({ syntheticSource: true, scenario: 'revisit', nativeModel: true, durationMs: Date.now() - started, topics: live.points.length, unavailable: live.unavailableSourceCount }))
      return
    }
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
