import { describe, expect, it } from 'vitest'
import { selectLlmPlan } from '../src/main/pipeline/llm'
import { resolveLiveEngine } from '../src/main/pipeline/simul'
import { SayStreamTextBuffer } from '../src/main/pipeline/tts/sayStream'
import { createStreamingTts } from '../src/main/pipeline/simul'
import { createTts } from '../src/main/pipeline/tts'

describe('S20-2 プロバイダ選択マトリクス', () => {
  it.each([
    ['cloud', true, 'openai'],
    ['cloud', false, 'ollama-probe'],
    ['local', true, 'llama-local'],
    ['local', false, 'llama-local']
  ] as const)('%s × OpenAIキー=%s → %s', (mode, hasKey, expected) => {
    expect(selectLlmPlan(mode, hasKey)).toBe(expected)
  })
})

describe('S20-4 localモードのlive通訳', () => {
  it.each(['auto', 'realtime'] as const)('%s指定でもsimulへ固定する', (pref) => {
    expect(
      resolveLiveEngine(pref, { hasOpenAiKey: true, hasLlm: true, localMode: true })
    ).toBe('simul')
  })

  it('cloudモードの既存auto選択を維持する', () => {
    expect(
      resolveLiveEngine('auto', { hasOpenAiKey: true, hasLlm: true, localMode: false })
    ).toBe('realtime')
    expect(
      resolveLiveEngine('auto', { hasOpenAiKey: false, hasLlm: true, localMode: false })
    ).toBe('simul')
    expect(
      resolveLiveEngine('simul', { hasOpenAiKey: true, hasLlm: true, localMode: false })
    ).toBe('simul')
  })
})

describe('S20-5 sayStreamの文分割', () => {
  it('localモードは逐次・simulともsay実装を選ぶ', () => {
    expect(createTts('local').name).toBe('say')
    expect(createStreamingTts('auto', 'local').name).toBe('say-stream')
  })

  it.each([
    ['ja', '短い', '断片です。'],
    ['en', 'Short', ' fragment.'],
    ['zh', '很短', '的片段。']
  ] as const)('%s: 短い断片を保留し、文境界でまとめて出す', (_lang, first, second) => {
    const buffer = new SayStreamTextBuffer({ minChunkChars: 12, maxChunkWaitMs: 800 })
    expect(buffer.append(first, 0)).toEqual([])
    expect(buffer.append(second, 100)).toEqual([first + second])
    expect(buffer.flush()).toEqual([])
  })

  it.each([
    ['ja', '句読点なしの短い断片'],
    ['en', 'short fragment'],
    ['zh', '没有句号的短片段']
  ] as const)('%s: flushで保留中の全文を吐き切る', (_lang, text) => {
    const buffer = new SayStreamTextBuffer({ minChunkChars: 30, maxChunkWaitMs: 800 })
    expect(buffer.append(text, 0)).toEqual([])
    expect(buffer.flush()).toEqual([text])
    expect(buffer.flush()).toEqual([])
  })
})
