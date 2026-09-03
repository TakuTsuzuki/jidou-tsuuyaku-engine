import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import {
  filterTranscriptSegments,
  isNearBottom,
  normalizeTranscriptDisplay,
  transcriptLines
} from '@shared/transcriptView'

const seg = (over: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 'u0',
  speaker: 'S1',
  lang: 'en',
  text: 'Hello there.',
  isFinal: true,
  startMs: 0,
  ...over
})

const langs = { meetingLang: 'en', myLang: 'ja' } as const

describe('S3 v3: 表示形式と発話者の直交射影', () => {
  it('訳＋原文は相手発話を自分言語の訳から表示する', () => {
    expect(transcriptLines(
      seg({ translations: { ja: 'こんにちは。' } }),
      'translated_with_original',
      langs
    )).toEqual([
      { lang: 'ja', text: 'こんにちは。', isOriginal: false },
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('訳＋原文は自分発話を相手言語の訳から表示する', () => {
    expect(transcriptLines(seg({
      speaker: 'me', lang: 'ja', text: 'おはよう', translations: { en: 'Morning' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Morning', isOriginal: false },
      { lang: 'ja', text: 'おはよう', isOriginal: true }
    ])
  })

  it('原文形式は訳の状態にかかわらず原文1行にする', () => {
    expect(transcriptLines(seg({
      translations: { ja: 'こんにちは。' }, translationStates: { ja: 'done' }
    }), 'original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('partialは未着訳のplaceholderを出さず、到着済みの暫定訳だけを先頭に出す', () => {
    expect(transcriptLines(seg({
      isFinal: false, translationStates: { ja: 'running' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
    expect(transcriptLines(seg({
      isFinal: false,
      translations: { ja: 'こんにちは(暫定)' },
      translationStates: { ja: 'running' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'ja', text: 'こんにちは(暫定)', isOriginal: false, provisional: true },
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('finalの実翻訳job中だけplaceholderを訳側に出す', () => {
    expect(transcriptLines(seg({
      translationStates: { ja: 'queued' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'ja', text: null, isOriginal: false },
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('same-language pairは原文を重複させない', () => {
    expect(transcriptLines(seg({ lang: 'ja', text: 'そうですね' }),
      'translated_with_original', { meetingLang: 'ja', myLang: 'ja' })).toEqual([
      { lang: 'ja', text: 'そうですね', isOriginal: true }
    ])
  })

  it('発話者filterは入力配列を変更せず両laneを独立に射影する', () => {
    const remote = seg({ id: 'remote' })
    const me = seg({ id: 'me', speaker: 'me', lang: 'ja', text: '自分' })
    const input = [remote, me]
    expect(filterTranscriptSegments(input, 'remote')).toEqual([remote])
    expect(filterTranscriptSegments(input, 'me')).toEqual([me])
    expect(filterTranscriptSegments(input, 'both')).toEqual(input)
    expect(input).toEqual([remote, me])
  })

  it('永続値を明示的な既定値へ正規化する', () => {
    expect(normalizeTranscriptDisplay(null)).toEqual({
      format: 'translated_with_original', speakers: 'both'
    })
    expect(normalizeTranscriptDisplay({ format: 'original', speakers: 'me' })).toEqual({
      format: 'original', speakers: 'me'
    })
    expect(normalizeTranscriptDisplay({ format: 'legacy', speakers: 'remote' })).toEqual({
      format: 'translated_with_original', speakers: 'remote'
    })
  })
})

describe('S18-2 最下部付近判定(isNearBottom)', () => {
  it('既定threshold=40pxの境界上は追従し、1px超えると追従しない', () => {
    expect(isNearBottom(60, 200, 100)).toBe(true)
    expect(isNearBottom(59, 200, 100)).toBe(false)
  })

  it('スクロール不要ならscrollTopにかかわらず常に追従する', () => {
    expect(isNearBottom(0, 100, 100)).toBe(true)
    expect(isNearBottom(0, 80, 100)).toBe(true)
  })

  it('任意thresholdを適用する', () => {
    expect(isNearBottom(80, 200, 100, 20)).toBe(true)
    expect(isNearBottom(79, 200, 100, 20)).toBe(false)
  })
})
