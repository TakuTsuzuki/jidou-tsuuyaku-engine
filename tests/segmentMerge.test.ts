import { describe, expect, it } from 'vitest'
import {
  mergeText,
  shouldMerge,
  type MergeableSegment
} from '@shared/segmentMerge'

const segment = (overrides: Partial<MergeableSegment> = {}): MergeableSegment => ({
  id: 's1',
  speaker: 'S1',
  lang: 'en',
  text: 'hello',
  startMs: 1_000,
  endMs: 2_000,
  ...overrides
})

describe('R17 shouldMerge: 同一話者の近接した確定発話を集約', () => {
  it('同一話者・同一言語で2秒以内ならtrue', () => {
    expect(shouldMerge(segment(), segment({ id: 's2', startMs: 4_000 }))).toBe(true)
  })

  it('話者違い・言語違い・2秒超はfalse', () => {
    expect(shouldMerge(segment(), segment({ speaker: 'S2', startMs: 3_000 }))).toBe(false)
    expect(shouldMerge(segment(), segment({ lang: 'ja', startMs: 3_000 }))).toBe(false)
    expect(shouldMerge(segment(), segment({ startMs: 4_001 }))).toBe(false)
  })

  it('直前セグメントがなければfalse', () => {
    expect(shouldMerge(null, segment())).toBe(false)
  })
})

describe('R17 mergeText: 言語ごとの連結', () => {
  it('日本語は無空白で連結する', () => {
    expect(mergeText('今日は', 'いい天気です', 'ja')).toBe('今日はいい天気です')
  })

  it('英語はスペースで連結する', () => {
    expect(mergeText('How are', 'you?', 'en')).toBe('How are you?')
  })
})
