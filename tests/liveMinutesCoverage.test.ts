import { describe, expect, it } from 'vitest'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { buildFmRequest, type FmChatParams } from '../src/main/pipeline/appleFm'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, startMs: number, speaker = 'S1'): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs }
}

function responseFor(request: { messages: Array<{ content: string }> }) {
  const prompt = request.messages.at(-1)?.content ?? ''
  const rows = [...prompt.matchAll(/"segmentId":"([^"]+)"[^\n]*"speaker":"([^"]+)"[^\n]*"text":"([^"]+)"/gu)]
  return {
    coveredSegmentIds: rows.map((match) => match[1]),
    closures: [],
    facts: rows.map((match) => ({
      kind: 'point', topic: match[1], text: `${match[1]}の論点`, speaker: match[2],
      owner: '', due: '', importance: 2,
      evidence: [{ segmentId: match[1], quote: match[3].slice(0, 12) }]
    }))
  }
}

function fakeLlm(local = false, maxPromptChars?: number) {
  const calls: Array<{ model: string; messages: Array<{ role: string; content: string }>; response_format?: unknown }> = []
  const effectivePrompts: string[] = []
  const create = async (request: FmChatParams & { response_format?: unknown }) => {
    calls.push(request as never)
    if (maxPromptChars !== undefined) {
      effectivePrompts.push(buildFmRequest(request, {
        helperSrc: '/nonexistent', helperBin: '/nonexistent', label: 'fake-apple',
        idleShutdownMs: 90_000, maxPromptChars, defaultMaxTokens: 700,
        inactivityTimeoutMs: 30_000, temperature: 0.3
      }).prompt)
    }
    return { choices: [{ message: { content: JSON.stringify(responseFor(request)) } }] }
  }
  return {
    calls,
    effectivePrompts,
    llm: {
      local,
      ...(maxPromptChars === undefined ? {} : { promptMaxChars: maxPromptChars }),
      fastModel: 'fake-fast', qualityModel: 'fake-quality', minutesModel: 'fake-minutes',
      label: 'fake', client: { chat: { completions: { create } } }
    }
  }
}

describe('S49/S60 リアルタイム議事録の全発言coverage', () => {
  it('長いログを会議時刻順の独立chunkへ一度ずつ渡し、中央の事実も台帳へ残す', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('last', `最後の納期。${'確認'.repeat(30)}`, 120_000))
    store.addSegment(segment('first', `冒頭の予算。${'背景'.repeat(30)}`, 0))
    store.addSegment(segment('middle', `中盤の技術課題。${'検討'.repeat(30)}`, 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 70 })

    const live = await generator.update('ja', 'detailed')

    expect(calls.length).toBeGreaterThan(1)
    const prompts = calls.map((call) => call.messages.at(-1)?.content ?? '')
    for (const id of ['first', 'middle', 'last']) {
      expect(prompts.filter((prompt) => prompt.includes(`"segmentId":"${id}"`))).toHaveLength(1)
      expect(live.points.some((point) => point.text === `${id}の論点`)).toBe(true)
    }
    expect(prompts.join('\n').indexOf('冒頭の予算')).toBeLessThan(prompts.join('\n').indexOf('最後の納期'))
    expect(prompts.join('\n')).not.toContain('previous_state')
  })

  it('既処理prefixが不変なら新着suffixだけを抽出し、粒度変更はLLMを呼ばず再投影する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭で予算を議論した。', 0))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja', 'standard')
    calls.length = 0

    store.addSegment(segment('last', '最後に納期を決定した。', 60_000))
    await generator.update('ja', 'standard')
    expect(calls).toHaveLength(1)
    expect(calls[0].messages.at(-1)?.content).not.toContain('冒頭で予算')
    expect(calls[0].messages.at(-1)?.content).toContain('最後に納期')

    calls.length = 0
    const detailed = await generator.update('ja', 'detailed')
    expect(calls).toHaveLength(0)
    expect(detailed.points.map((point) => point.text)).toEqual(['firstの論点', 'lastの論点'])
  })

  it('次のchunkで明示回答された質問をactive registerの根拠付きclosureで閉じる', async () => {
    const calls: Array<{ messages: Array<{ content: string }> }> = []
    const create = async (request: { messages: Array<{ content: string }> }) => {
      calls.push(request)
      const prompt = request.messages.at(-1)?.content ?? ''
      if (prompt.includes('QUESTION_SOURCE')) {
        return { choices: [{ message: { content: JSON.stringify({
          coveredSegmentIds: ['question'],
          facts: [{
            kind: 'question', topic: '提供日', text: '提供開始日はいつか', speaker: '',
            owner: '', due: '', importance: 3,
            evidence: [{ segmentId: 'question', quote: '提供開始日はいつですか' }]
          }],
          closures: []
        }) } }] }
      }
      const factId = prompt.match(/<active_register>[\s\S]*?"id":"([a-f0-9]+)"/u)?.[1]
      return { choices: [{ message: { content: JSON.stringify({
        coveredSegmentIds: ['answer'], facts: [],
        closures: [{
          factId, state: 'resolved',
          evidence: [{ segmentId: 'answer', quote: '9月15日に提供を開始します' }]
        }]
      }) } }] }
    }
    const store = new ContextStore()
    store.addSegment(segment('question', 'QUESTION_SOURCE 提供開始日はいつですか', 0))
    const generator = new LiveMinutesGenerator({
      local: false, fastModel: 'fake', qualityModel: 'fake', minutesModel: 'fake', label: 'fake',
      client: { chat: { completions: { create } } }
    } as never, store)
    expect((await generator.update('ja')).openQuestions).toEqual(['提供開始日はいつか'])

    store.addSegment(segment('answer', '9月15日に提供を開始します。', 60_000))
    expect((await generator.update('ja')).openQuestions).toEqual([])
    expect(calls[1]?.messages.at(-1)?.content).toContain('<active_register>')
    expect(calls[1]?.messages.at(-1)?.content).not.toContain('QUESTION_SOURCE')
  })

  it('明示rebuildは台帳を捨てて原文全体から再構築する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('first', '冒頭の主要イシュー。', 0))
    store.addSegment(segment('last', '末尾の決定事項。', 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 200 })
    await generator.update('ja')
    calls.length = 0
    await generator.update('ja', 'standard', { rebuild: true })
    expect(JSON.stringify(calls)).toContain('冒頭の主要イシュー')
    expect(JSON.stringify(calls)).toContain('末尾の決定事項')
  })

  it('Apple FMの実効prompt上限内で全segmentを欠落なく一度だけ渡す', async () => {
    const { effectivePrompts, llm } = fakeLlm(true, 650)
    const store = new ContextStore()
    for (let i = 0; i < 8; i++) {
      store.addSegment(segment(`source-${i}`, `SOURCE_${i} ${'long transcript '.repeat(10)}`, i * 60_000))
    }
    const generator = new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxTokens: 10_000 })
    await generator.update('ja', 'detailed')
    expect(effectivePrompts.length).toBeGreaterThan(1)
    for (const prompt of effectivePrompts) {
      expect(prompt).not.toContain('(前略)')
      expect(prompt).not.toContain('previous_state')
      expect(prompt.length).toBeLessThanOrEqual(650)
    }
    for (let i = 0; i < 8; i++) {
      expect(effectivePrompts.filter((prompt) => prompt.includes(`SOURCE_${i}`))).toHaveLength(1)
    }
  })

  it('promptが一般論・修辞疑問の昇格禁止と全factの根拠を要求する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('speech', '成功には努力が必要です。あなたなら何をしますか？', 0))
    await new LiveMinutesGenerator(llm as never, store).update('ja', 'detailed')
    const system = calls[0]?.messages[0]?.content ?? ''
    expect(system).toContain('一般論・助言・願望・例示')
    expect(system).toContain('修辞疑問')
    expect(system).toContain('segmentId')
    expect(system).toContain('原文引用')
  })

  it('terminal outcomeはpromptへ混入せず、outcomeだけの変更では再生成しない', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment({
      ...segment('terminal', '訳の状態を確認する。', 0),
      translationOutcomes: { en: { kind: 'failed', retryable: true, reason: 'dependency-unavailable' } },
      speechOutcome: { effectKey: 'terminal', kind: 'undelivered', lastFact: 'none', reason: 'no-route' }
    })
    const generator = new LiveMinutesGenerator(llm as never, store)
    await generator.update('ja')
    expect(JSON.stringify(calls)).not.toContain('dependency-unavailable')
    expect(JSON.stringify(calls)).not.toContain('undelivered')

    calls.length = 0
    store.addSegment({
      ...segment('terminal', '訳の状態を確認する。', 0),
      translations: { en: 'Check the translation state.' },
      translationOutcomes: { en: { kind: 'translated', provider: 'production-adapter', textBytes: 28 } }
    })
    await generator.update('ja')
    expect(calls).toHaveLength(0)
  })
})
