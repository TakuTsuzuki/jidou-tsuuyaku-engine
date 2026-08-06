// S2-3 モデル自動選択 / S2-4 <think>除去 / S2-5 頑健JSONパース(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { parseJsonLoose, pickOllamaModel, stripThink, stripThinkStream } from '../src/main/pipeline/llm'

describe('S2-3 pickOllamaModel', () => {
  it('preferred接頭辞の優先順で選ぶ', () => {
    expect(
      pickOllamaModel(['llama3:8b', 'qwen3.6:35b', 'gemma3:27b'], ['qwen3.6', 'gemma3'])
    ).toBe('qwen3.6:35b')
    expect(pickOllamaModel(['llama3:8b', 'gemma3:27b'], ['qwen3.6', 'gemma3'])).toBe('gemma3:27b')
  })
  it('preferredに無ければ先頭、空ならnull', () => {
    expect(pickOllamaModel(['mistral:7b'], ['qwen3.6'])).toBe('mistral:7b')
    expect(pickOllamaModel([], ['qwen3.6'])).toBeNull()
  })
})

describe('S2-4 stripThink', () => {
  it('<think>ブロックを除去する', () => {
    expect(stripThink('<think>考え中…</think>訳文です')).toBe('訳文です')
    expect(stripThink('訳文のみ')).toBe('訳文のみ')
    expect(stripThink('<think>a</think>本文<think>b</think>末尾')).toBe('本文末尾')
  })
})

describe('S2-4 stripThinkStream(チャンク分割に頑健)', () => {
  const collect = async (chunks: string[]): Promise<string> => {
    async function* src(): AsyncIterable<string> {
      for (const c of chunks) yield c
    }
    let out = ''
    for await (const d of stripThinkStream(src())) out += d
    return out
  }

  it('thinkなしはそのまま流す', async () => {
    expect(await collect(['Hello', ' world'])).toBe('Hello world')
  })
  it('チャンク跨ぎの<think>を除去する', async () => {
    expect(await collect(['<thi', 'nk>reason', 'ing</th', 'ink>Answer'])).toBe('Answer')
  })
  it('閉じタグ後のテキストが同一チャンクでも保持される', async () => {
    expect(await collect(['<think>x</think>訳', '文'])).toBe('訳文')
  })
})

describe('S2-5 parseJsonLoose', () => {
  it('純JSONをパースする', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 })
  })
  it('前後のノイズ・コードフェンスを無視する', () => {
    expect(parseJsonLoose('説明:\n```json\n{"a":1}\n```\n以上')).toEqual({ a: 1 })
    expect(parseJsonLoose('<think>t</think>{"replies":[]}')).toEqual({ replies: [] })
  })
  it('JSONが無ければ空オブジェクト', () => {
    expect(parseJsonLoose('no json here')).toEqual({})
  })
})
