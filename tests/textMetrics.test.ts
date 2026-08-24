import { describe, expect, it } from 'vitest'
import { cer, editDistance, normalizeForCer } from '../src/shared/textMetrics'

describe('textMetrics(CER純関数。退役したApple STTベンチ由来の共有資産)', () => {
  it('editDistanceの基本ケース', () => {
    expect(editDistance('', '')).toBe(0)
    expect(editDistance('abc', 'abc')).toBe(0)
    expect(editDistance('abc', 'axc')).toBe(1)
    expect(editDistance('abc', '')).toBe(3)
    expect(editDistance('kitten', 'sitting')).toBe(3)
  })

  it('normalizeForCerは空白・句読点・大文字小文字の揺れを吸収する', () => {
    expect(normalizeForCer('The Quarterly Budget!')).toBe('thequarterlybudget')
    expect(normalizeForCer('来週の金曜日に、行います。')).toBe('来週の金曜日に行います')
  })

  it('cerは完全一致0・完全不一致1近傍・部分誤りは比率になる', () => {
    expect(cer('来週の金曜日', '来週の金曜日')).toBe(0)
    expect(cer('abcd', 'abxd')).toBeCloseTo(0.25)
    expect(cer('', '')).toBe(0)
    expect(cer('', 'x')).toBe(1)
  })

  it('R23: 非既定ペア(zh)でも言語非依存で計測できる', () => {
    expect(cer('我们下周五进行预算审查', '我们下周五进行预算审查')).toBe(0)
    expect(cer('我们下周五进行预算审查', '我们下周五进行预算审')).toBeCloseTo(1 / 11)
  })
})
