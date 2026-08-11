import { describe, expect, it } from 'vitest'
import {
  isNoiseText,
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

/**
 * S27-12: 同語反復の幻覚フィルタ。**入力は実ログの実物**を使う(AP-15/AP-20:
 * 閾値を合成データで決めない)。上限(幻覚を落とす)と下限(正常な反復を落とさない)の
 * 両方を実データで固定する。
 */
describe('S27-12 同語反復の検出(無音入力での幻覚)', () => {
  it('実ログの幻覚を落とす', () => {
    // 相手ch / Apple SpeechAnalyzer(2026-08-11 実測)
    expect(isNoiseText('I, I, I, I, I, I, I, I, I stand this schedule')).toBe(true)
    // 自分ch / whisper(同セッションで観測)
    expect(isNoiseText('Oh, oh, oh, oh, oh, oh, oh, oh.')).toBe(true)
  })

  it('正常な発話の反復は落とさない(下限の確認)', () => {
    expect(isNoiseText('はいはい、そうですね')).toBe(false)
    expect(isNoiseText('そうそう、それで大丈夫です')).toBe(false)
    expect(isNoiseText('Yes, yes, I agree with that.')).toBe(false)
    expect(isNoiseText('来週の金曜日に予算のレビューを行います。')).toBe(false)
    expect(isNoiseText('The quarterly budget review is scheduled for next Friday.')).toBe(false)
  })

  it('長い語の繰り返しは詠唱でなく意味のある反復として通す', () => {
    // 「本当に」を4回続けるような強調は落とさない(トークン長で区別する)
    expect(isNoiseText('really really really really important')).toBe(false)
  })

  it('境界: 3連続は通し、4連続から落とす', () => {
    expect(isNoiseText('no, no, no, yes')).toBe(false)
    expect(isNoiseText('no, no, no, no, yes')).toBe(true)
  })
})
