import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import {
  filterTranscriptSegments,
  isNearBottom,
  normalizeTranscriptDisplay,
  transcriptLines
} from '@shared/transcriptView'

const segment = (overrides: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 'u0', speaker: 'S1', lang: 'en', text: 'Hello there.', isFinal: true, startMs: 0,
  ...overrides
})
const langs = { meetingLang: 'en', myLang: 'ja' } as const

describe('発言ログの直交する表示射影', () => {
  it('訳＋原文は相手発話を自分言語の訳から表示する', () => {
    expect(transcriptLines(segment({ translations: { ja: 'こんにちは。' } }), 'translated_with_original', langs))
      .toEqual([
        { lang: 'ja', text: 'こんにちは。', isOriginal: false },
        { lang: 'en', text: 'Hello there.', isOriginal: true }
      ])
  })

  it('訳＋原文は自分発話を相手言語の訳から表示する', () => {
    expect(transcriptLines(segment({ speaker: 'me', lang: 'ja', text: 'おはよう', translations: { en: 'Morning' } }),
      'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Morning', isOriginal: false },
      { lang: 'ja', text: 'おはよう', isOriginal: true }
    ])
  })

  it('原文形式は訳の状態にかかわらず原文1行にする', () => {
    expect(transcriptLines(segment({ translations: { ja: 'こんにちは。' } }), 'original', langs))
      .toEqual([{ lang: 'en', text: 'Hello there.', isOriginal: true }])
  })

  it('partialは到着済み暫定訳だけを先に出し、未着placeholderを出さない', () => {
    expect(transcriptLines(segment({ isFinal: false, translationStates: { ja: 'running' } }),
      'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
    expect(transcriptLines(segment({
      isFinal: false,
      translations: { ja: 'こんにちは(暫定)' },
      translationStates: { ja: 'running' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'ja', text: 'こんにちは(暫定)', isOriginal: false, provisional: true },
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('same-language pairは原文を重複させない', () => {
    expect(transcriptLines(segment({ lang: 'ja', text: 'そうですね' }),
      'translated_with_original', { meetingLang: 'ja', myLang: 'ja' }))
      .toEqual([{ lang: 'ja', text: 'そうですね', isOriginal: true }])
  })

  it('Core-12の原文言語をunknownへ落とさない', () => {
    expect(transcriptLines(segment({ lang: 'ar', text: 'مرحبا' }), 'original', { meetingLang: 'ar', myLang: 'en' }))
      .toEqual([{ lang: 'ar', text: 'مرحبا', isOriginal: true }])
  })

  it('発話者filterは入力配列を変更せず両laneを独立に射影する', () => {
    const remote = segment({ id: 'remote' })
    const me = segment({ id: 'me', speaker: 'me', lang: 'ja', text: '自分' })
    const input = [remote, me]
    expect(filterTranscriptSegments(input, 'remote')).toEqual([remote])
    expect(filterTranscriptSegments(input, 'me')).toEqual([me])
    expect(filterTranscriptSegments(input, 'both')).toEqual(input)
    expect(input).toEqual([remote, me])
  })

  it('永続値を軸ごとの既定値へ正規化する', () => {
    expect(normalizeTranscriptDisplay(null)).toEqual({ format: 'translated_with_original', speakers: 'both' })
    expect(normalizeTranscriptDisplay({ format: 'original', speakers: 'me' })).toEqual({ format: 'original', speakers: 'me' })
    expect(normalizeTranscriptDisplay({ format: 'legacy', speakers: 'remote' }))
      .toEqual({ format: 'translated_with_original', speakers: 'remote' })
  })
})

describe('最下部付近判定', () => {
  it('境界とスクロール不要を判定する', () => {
    expect(isNearBottom(60, 200, 100)).toBe(true)
    expect(isNearBottom(59, 200, 100)).toBe(false)
    expect(isNearBottom(0, 100, 100)).toBe(true)
  })
})
