import { describe, expect, it, vi } from 'vitest'
import {
  configureMeteredLlmRelay,
  getLlm,
  processingModeForLlmLane,
  selectLlmPlan,
  setMinutesProcessingMode,
  setProcessingMode
} from '../src/main/pipeline/llm'
import { resolveLiveEngine } from '../src/main/pipeline/simul'
import { SayStreamTextBuffer } from '../src/main/pipeline/tts/sayStream'

describe('S20-2/S30-1 プロバイダ選択マトリクス', () => {
  it.each([
    ['cloud', true, 'openai'],
    ['cloud', false, 'apple-fm'],
    ['local', true, 'apple-fm'],
    ['local', false, 'apple-fm']
  ] as const)('%s × OpenAIキー=%s → %s', (mode, hasKey, expected) => {
    expect(selectLlmPlan(mode, hasKey)).toBe(expected)
  })

  it('S60: 通訳cloudでも議事録は既定local、明示opt-in後だけcloudになる', () => {
    setProcessingMode('cloud')
    setMinutesProcessingMode('local')
    expect(processingModeForLlmLane('subtitle')).toBe('cloud')
    expect(processingModeForLlmLane('minutes')).toBe('local')
    expect(processingModeForLlmLane('live-minutes')).toBe('local')
    setMinutesProcessingMode('cloud')
    expect(processingModeForLlmLane('minutes')).toBe('cloud')
  })

  it('Commercialのcloud議事録はBYOKでなく計量relayを選ぶ', async () => {
    const relay = { chat: { completions: { create: vi.fn() } } } as never
    configureMeteredLlmRelay(relay)
    setMinutesProcessingMode('cloud')
    await expect(getLlm('minutes', true)).resolves.toEqual(expect.objectContaining({
      client: relay,
      minutesModel: 'gpt-5.6-terra',
      provider: 'metered-relay',
      local: false
    }))
    configureMeteredLlmRelay(null)
    setMinutesProcessingMode('local')
  })

  it('Commercialの計量relayが未設定ならcloud指定をlocalへ黙って縮退しない', async () => {
    configureMeteredLlmRelay(null, true)
    setMinutesProcessingMode('cloud')
    await expect(getLlm('minutes', true)).resolves.toBeNull()
    configureMeteredLlmRelay(null, false)
    setMinutesProcessingMode('local')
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
