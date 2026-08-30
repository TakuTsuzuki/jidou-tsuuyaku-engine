import { describe, expect, it } from 'vitest'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, startMs: number): TranscriptSegment {
  return { id, speaker: 'S1', lang: 'ja', text, isFinal: true, startMs }
}

function fakeLlm() {
  const calls: Array<{ messages: Array<{ role: string; content: string }> }> = []
  const create = async (request: { messages: Array<{ role: string; content: string }> }) => {
    calls.push(request)
    return {
      choices: [{
        message: {
          content: JSON.stringify({
            currentIssue: '全体課題',
            overview: '会議全体を統合',
            points: [{ speaker: 'S1', text: '主要論点' }],
            decisions: [],
            actionItems: [],
            openQuestions: []
          })
        }
      }]
    }
  }
  return {
    calls,
    llm: {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }
  }
}

describe('S49-1 リアルタイム議事録の全発言coverage', () => {
  it('長いログも先頭から末尾まで時系列チャンクで一度ずつ参照する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', `会議冒頭の予算課題。${'背景'.repeat(30)}`, 0))
    store.addSegment(segment('middle', `中盤の技術課題。${'検討'.repeat(30)}`, 60_000))
    store.addSegment(segment('last', `最後の納期確認。${'確認'.repeat(30)}`, 120_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 70 })

    await generator.update('ja', 'standard')

    expect(calls.length).toBeGreaterThan(1)
    const prompts = calls.map((call) => call.messages.at(-1)?.content ?? '').join('\n')
    expect(prompts).toContain('会議冒頭の予算課題')
    expect(prompts).toContain('中盤の技術課題')
    expect(prompts).toContain('最後の納期確認')
    expect(prompts.indexOf('会議冒頭')).toBeLessThan(prompts.indexOf('最後の納期'))
  })

  it('別STTレーンから到着順が前後しても会議時刻順で統合する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('last-arrived-first', '時刻上は最後の発言。', 120_000))
    store.addSegment(segment('first-arrived-last', '時刻上は最初の発言。', 0))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })

    await generator.update('ja', 'standard')

    const prompt = calls[0].messages.at(-1)?.content ?? ''
    expect(prompt.indexOf('時刻上は最初')).toBeLessThan(prompt.indexOf('時刻上は最後'))
  })

  it('既処理prefixが不変なら新着だけを前回の全体状態へ統合する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭で予算を議論した。', 0))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'standard')
    calls.length = 0

    store.addSegment(segment('last', '最後に納期を決定した。', 60_000))
    await generator.update('ja', 'standard')

    expect(calls).toHaveLength(1)
    const prompt = calls[0].messages.at(-1)?.content ?? ''
    expect(prompt).toContain('previous_state')
    expect(prompt).not.toContain('冒頭で予算を議論した')
    expect(prompt).toContain('最後に納期を決定した')
  })

  it('粒度変更時は全発言を再評価して詳細向け指示を使う', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭の決定事項。', 0))
    store.addSegment(segment('last', '最後の未解決事項。', 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'concise')
    calls.length = 0

    await generator.update('ja', 'detailed')

    const wire = JSON.stringify(calls)
    expect(wire).toContain('冒頭の決定事項')
    expect(wire).toContain('最後の未解決事項')
    expect(wire).toContain('詳細')
  })

  it('明示的な全体更新は同じ粒度でも先頭から再構築する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭の主要イシュー。', 0))
    store.addSegment(segment('last', '末尾の決定事項。', 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'standard')
    calls.length = 0

    await generator.update('ja', 'standard', { rebuild: true })

    const wire = JSON.stringify(calls)
    expect(wire).toContain('冒頭の主要イシュー')
    expect(wire).toContain('末尾の決定事項')
  })

  it('terminal outcomeはLLM promptへ混入させず、outcomeだけの確定では再生成しない', async () => {
    // 2026-08-30ユーザー裁定: lifecycle終端情報は内部観測(journal/停止時集約)専用。
    // 議事録LLM入力・発言ログUIなど顧客向け表面に出さない。
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment({
      ...segment('terminal', '訳の状態を確認する。', 0),
      translationOutcomes: { en: { kind: 'failed', retryable: true, reason: 'dependency-unavailable' } },
      speechOutcome: { effectKey: 'terminal', kind: 'undelivered', lastFact: 'none', reason: 'no-route' }
    })
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja')
    const wire = JSON.stringify(calls)
    expect(wire).toContain('訳の状態を確認する')
    expect(wire).not.toContain('訳失敗')
    expect(wire).not.toContain('未送出')
    expect(wire).not.toContain('terminal:')

    calls.length = 0
    store.addSegment({
      ...segment('terminal', '訳の状態を確認する。', 0),
      translations: { en: 'Check the translation state.' },
      translationOutcomes: { en: { kind: 'translated', provider: 'production-adapter', textBytes: 28 } }
    })
    await generator.update('ja')
    expect(JSON.stringify(calls)).not.toContain('訳完了')
    expect(JSON.stringify(calls)).not.toContain('bytes')
  })
})
