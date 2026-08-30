// S12: 自動保存と手動エクスポートで共用する文字起こしMarkdown
import { describe, expect, it } from 'vitest'
import { renderTranscriptMarkdown } from '@shared/transcriptMarkdown'
import type { TranscriptSegment } from '@shared/types'

describe('S12 renderTranscriptMarkdown', () => {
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
