import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../src/shared/types'
import { captionItems } from '../src/shared/captionRail'

const segment = (overrides: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 's-1',
  speaker: 'S1',
  lang: 'en',
  text: 'We will ship on Friday.',
  translations: { ja: '金曜日に出荷します。' },
  isFinal: true,
  startMs: 1_000,
  endMs: 2_000,
  ...overrides
})

describe('S60-3 caption projection', () => {
  it('相手だけを残し、自分向け訳を主・原文を従にする', () => {
    const items = captionItems([
      segment({ id: 'remote' }),
      segment({ id: 'me', speaker: 'me', text: '自分の発話', translations: { en: 'Mine' } })
    ], 'ja')

    expect(items).toEqual([{
      id: 'remote',
      speakerLabel: '相手 1',
      primary: '金曜日に出荷します。',
      primaryLanguage: 'ja',
      original: 'We will ship on Friday.',
      originalLanguage: 'en',
      pending: false,
      final: true
    }])
  })

  it('訳待ちpartialは原文を主位置に置き、同一言語は同文を二重表示しない', () => {
    expect(captionItems([
      segment({ id: 'partial', translations: undefined, isFinal: false }),
      segment({ id: 'same', lang: 'ja', text: '議事録として使います。', translations: undefined })
    ], 'ja')).toEqual([
      {
        id: 'partial',
        speakerLabel: '相手 1',
        primary: 'We will ship on Friday.',
        primaryLanguage: 'en',
        original: null,
        originalLanguage: null,
        pending: true,
        final: false
      },
      {
        id: 'same',
        speakerLabel: '相手 1',
        primary: '議事録として使います。',
        primaryLanguage: 'ja',
        original: null,
        originalLanguage: null,
        pending: false,
        final: true
      }
    ])
  })

  it('時系列を維持したまま最大100件に有界化する', () => {
    const input = Array.from({ length: 110 }, (_, index) => segment({
      id: `s-${index}`,
      startMs: index * 1_000
    }))
    const items = captionItems(input, 'ja')
    expect(items).toHaveLength(100)
    expect(items[0]?.id).toBe('s-10')
    expect(items[99]?.id).toBe('s-109')
  })
})
