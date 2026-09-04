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
            facts: []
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

  it('既処理prefixが不変なら新着だけを抽出し、生成済み議事録を入力へ戻さない', async () => {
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
    expect(prompt).not.toContain('previous_state')
    expect(prompt).not.toContain('冒頭で予算を議論した')
    expect(prompt).toContain('最後に納期を決定した')
  })

  it('minutes provider復旧で既処理 transcriptを暗黙再送せず新着だけを送る', async () => {
    const first = fakeLlm()
    const recovered = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('before-recovery', '復旧前の議論。', 0))
    const generator = new LiveMinutesGenerator(first.llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'standard')

    generator.replaceLlm(recovered.llm as never)
    store.addSegment(segment('after-recovery', '復旧後の新しい議論。', 60_000))
    await generator.update('ja', 'standard')

    expect(recovered.calls).toHaveLength(1)
    const prompt = recovered.calls[0].messages.at(-1)?.content ?? ''
    expect(prompt).not.toContain('復旧前の議論')
    expect(prompt).toContain('復旧後の新しい議論')
  })

  it('粒度変更は検証済み台帳の投影だけを変え、再抽出しない', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭の決定事項。', 0))
    store.addSegment(segment('last', '最後の未解決事項。', 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'concise')
    calls.length = 0

    await generator.update('ja', 'detailed')

    expect(calls).toHaveLength(0)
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

  it('LLMが同一内容を大量反復しても表示へは一件しか通さない', async () => {
    const store = new ContextStore()
    const text = 'がん検体の解析を住宅サービスに活用する可能性を探る。'
    store.addSegment(segment('evidence-1', text, 0))
    const create = async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            facts: Array.from({ length: 16 }, (_, index) => ({
              kind: index % 3 === 0 ? 'action' : index % 3 === 1 ? 'question' : 'point',
              segmentId: 'evidence-1',
              quote: text
            }))
          })
        }
      }]
    })
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }
    const generator = new LiveMinutesGenerator(llm as never, store)

    const live = await generator.update('ja', 'standard')

    const all = [
      live.currentIssue,
      ...live.points.map((point) => point.text),
      ...live.decisions.map((item) => item.text),
      ...(live.actionItems ?? []).map((item) => item.text),
      ...live.openQuestions.map((item) => item.text)
    ]
    expect(all.filter(Boolean)).toEqual([text])
  })

  it('LLMが架空ID・改変quoteを返しても表示せず、原文の安全な抜粋へ縮退する', async () => {
    const store = new ContextStore()
    store.addSegment(segment('real-1', '解析条件を次回確認する。', 0))
    const create = async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            facts: [
              { kind: 'decision', segmentId: 'fake-999', quote: '本番採用を決定した。' },
              { kind: 'action', segmentId: 'real-1', quote: '解析条件を本日確定する。' }
            ]
          })
        }
      }]
    })
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }
    const generator = new LiveMinutesGenerator(llm as never, store)

    const live = await generator.update('ja', 'standard')

    expect(live.decisions).toEqual([])
    expect(live.actionItems).toEqual([])
    expect(live.currentIssue).toBe('解析条件を次回確認する。')
    expect(live.points).toEqual([])
  })

  it('各LLM入力をApple FM上限未満へ分割し、一つの長い発言も黙って欠落させない', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    const longText = `長い説明の先頭。${'解析条件を確認する。'.repeat(180)}長い説明の末尾。`
    store.addSegment(segment('long', longText, 0))
    const generator = new LiveMinutesGenerator(llm as never, store, {
      sourceChunkMaxTokens: 10_000,
      sourceChunkMaxChars: 900
    })

    const live = await generator.update('ja', 'standard')

    expect(calls.length).toBeGreaterThan(1)
    for (const call of calls) {
      expect(call.messages.at(-1)?.content.length ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(900)
    }
    expect(JSON.stringify(calls)).toContain('長い説明の先頭')
    expect(JSON.stringify(calls)).toContain('長い説明の末尾')
    expect(live.currentIssue).toBe(longText)
    expect(live.points).toEqual([])
  })

  it('複数チャンクの途中失敗ではcoverageをcommitせず、再試行で失敗前チャンクも処理する', async () => {
    const store = new ContextStore()
    store.addSegment(segment('first', '最初の確定発言。', 0))
    let failSecondChunk = false
    let attemptCalls = 0
    let prompts: string[] = []
    const create = async (request: { messages: Array<{ role: string; content: string }> }) => {
      attemptCalls += 1
      prompts.push(request.messages.at(-1)?.content ?? '')
      if (failSecondChunk && attemptCalls === 2) throw new Error('injected chunk failure')
      return { choices: [{ message: { content: JSON.stringify({ facts: [] }) } }] }
    }
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }
    const generator = new LiveMinutesGenerator(llm as never, store, {
      sourceChunkMaxTokens: 10_000,
      sourceChunkMaxChars: 420
    })
    await generator.update('ja', 'standard')

    const longText = `再試行対象の先頭。${'異なる解析条件を順番に確認する。'.repeat(90)}再試行対象の末尾。`
    store.addSegment(segment('long', longText, 60_000))
    failSecondChunk = true
    attemptCalls = 0
    prompts = []
    await expect(generator.update('ja', 'standard')).rejects.toThrow('injected chunk failure')
    expect(prompts.join('\n')).toContain('再試行対象の先頭')

    failSecondChunk = false
    attemptCalls = 0
    prompts = []
    await generator.update('ja', 'standard')
    const retried = prompts.join('\n')
    expect(retried).toContain('再試行対象の先頭')
    expect(retried).toContain('再試行対象の末尾')
  })
})
