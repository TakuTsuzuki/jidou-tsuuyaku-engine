// S2-3 モデル自動選択 / S2-4 <think>除去 / S2-5 頑健JSONパース / S30-1 Apple FM(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { fmReasonMessage, parseJsonLoose, stripThink } from '../src/main/pipeline/llm'

describe('S2-4 stripThink', () => {
  it('<think>ブロックを除去する', () => {
    expect(stripThink('<think>考え中…</think>訳文です')).toBe('訳文です')
    expect(stripThink('訳文のみ')).toBe('訳文のみ')
    expect(stripThink('<think>a</think>本文<think>b</think>末尾')).toBe('本文末尾')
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

describe('S30-1 fmReasonMessage(Apple Intelligence不可理由の案内)', () => {
  it('既知理由は具体的な操作案内へ変換する', () => {
    expect(fmReasonMessage('appleIntelligenceNotEnabled')).toContain('システム設定')
    expect(fmReasonMessage('modelNotReady')).toContain('準備中')
    expect(fmReasonMessage('deviceNotEligible')).toContain('非対応')
    expect(fmReasonMessage('osTooOld')).toContain('macOS 26')
  })
  it('未知理由・undefinedも文字列を返す', () => {
    expect(fmReasonMessage('weird')).toContain('weird')
    expect(fmReasonMessage(undefined)).toContain('不明')
  })
})
