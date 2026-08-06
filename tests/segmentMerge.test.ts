import { describe, expect, it } from 'vitest'
import {
  isEchoOfRemote,
  isSentenceEnd,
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

describe('R17 isEchoOfRemote: meの二重記録ガード', () => {
  it('完全一致・空白差・句読点差はtrue', () => {
    expect(isEchoOfRemote('Hello world', ['Hello world'])).toBe(true)
    expect(isEchoOfRemote('H e l l o world', ['Hello world'])).toBe(true)
    expect(isEchoOfRemote('こんにちは、世界！', ['こんにちは世界'])).toBe(true)
  })

  it('無関係な文はfalse', () => {
    expect(isEchoOfRemote('今日は晴れです', ['明日の会議は十時です'])).toBe(false)
  })
})

describe('R17 isSentenceEnd: 文末記号の判定', () => {
  it('日英の文末記号と省略記号を検出する', () => {
    expect(isSentenceEnd('了解しました。')).toBe(true)
    expect(isSentenceEnd('Sounds good!')).toBe(true)
    expect(isSentenceEnd('Really?')).toBe(true)
    expect(isSentenceEnd('なるほど…')).toBe(true)
  })

  it('文末記号がない断片はfalse', () => {
    expect(isSentenceEnd('それでは次の')).toBe(false)
  })
})
