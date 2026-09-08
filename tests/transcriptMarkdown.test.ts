// S12: 自動保存と手動エクスポートで共用する文字起こしMarkdown
import { describe, expect, it } from 'vitest'
import { renderTranscriptMarkdown, renderMinutesWithTranscript } from '@shared/transcriptMarkdown'
import type { TranscriptSegment } from '@shared/types'

describe('S12 renderTranscriptMarkdown', () => {
  it('詳細exportは議事録を先頭、全文の時系列文字起こしをその下に置く', () => {
    const segments: TranscriptSegment[] = [
      { id: 'late', speaker: 'me', lang: 'ja', text: '最後の発言。', isFinal: true, startMs: 120_000 },
      { id: 'first', speaker: 'S1', lang: 'en', text: 'First statement.', translations: { ja: '最初の発言。' }, isFinal: true, startMs: 0 },
      { id: 'partial', speaker: 'S1', lang: 'en', text: 'Unfinished', isFinal: false, startMs: 130_000 }
    ]
    const markdown = renderMinutesWithTranscript('## 概要\n会議全体の要約。\n### 予算\n予算の議論。', segments)
    expect(markdown.startsWith('## 議事録\n')).toBe(true)
    expect(markdown).toContain('### 概要\n会議全体の要約。\n#### 予算')
    expect(markdown.indexOf('会議全体の要約')).toBeLessThan(markdown.indexOf('## 文字起こし全文'))
    expect(markdown.indexOf('## 文字起こし全文')).toBeLessThan(markdown.indexOf('First statement.'))
    expect(markdown.indexOf('First statement.')).toBeLessThan(markdown.indexOf('最後の発言。'))
    expect(markdown).toContain('日本語: 最初の発言。')
    expect(markdown).not.toContain('Unfinished')
    expect(segments[0].id).toBe('late')
  })

  it('時刻・話者・原文・言語別翻訳を安定したMarkdownへ変換する', () => {
    const segments: TranscriptSegment[] = [
      {
        id: 's1',
        speaker: 'S1',
        lang: 'en',
        text: 'Hello\n world.',
        translations: { ja: 'こんにちは。' },
        isFinal: true,
        startMs: 65_400,
        endMs: 67_000
      },
      {
        id: 's2',
        speaker: 'me',
        lang: 'ja',
        text: '確認します。',
        translations: { en: 'I will check.' },
        isFinal: true,
        startMs: 125_000,
        endMs: 126_000
      }
    ]

    expect(renderTranscriptMarkdown(segments)).toMatchInlineSnapshot(`
      "- **[01:05] S1**: Hello world.
        - 日本語: こんにちは。
      - **[02:05] me**: 確認します。
        - English: I will check."
    `)
  })

  it('terminal outcomeは顧客向けtranscript書き出しへ混入させない(2026-08-30裁定)', () => {
    const segment: TranscriptSegment = {
      id: 'me-1', speaker: 'me', lang: 'ja', text: '確認します。', isFinal: true, startMs: 0,
      speechOutcome: {
        effectKey: 'me-1', kind: 'driver-progress-observed', playbackGeneration: 3,
        playedFrames: 480, ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
        committedFrameCounterBefore: '100', committedFrameCounterAfter: '580',
        committedFramesObserved: '480', confirmation: 'payload-uncorrelated'
      }
    }
    const rendered = renderTranscriptMarkdown([segment])
    expect(rendered).toContain('確認します。')
    expect(rendered).not.toContain('delivery')
    expect(rendered).not.toContain('driver進行')
  })
})
