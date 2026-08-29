import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TranscriptPane } from '../src/renderer/src/components/TranscriptPane'

describe('S3/S26: 発言ログの開始状態', () => {
  it('開始後の空画面は未開始案内を残さず、聞き取り中であることを伝える', () => {
    render(
      <TranscriptPane
        segments={[]}
        meetingLang="en"
        myLang="ja"
        listening
        onPaneMenu={() => undefined}
      />
    )

    expect(screen.getByText(/聞き取り中です/u)).toBeTruthy()
    expect(screen.queryByText(/「● 開始」で聞き取りを始めます/u)).toBeNull()
  })

  it('live/history共通paneでtranslationとdeliveryの非成功を表示する', () => {
    render(<TranscriptPane
      segments={[{
        id: 'outcome', speaker: 'me', lang: 'ja', text: '確認', isFinal: true, startMs: 0,
        speechOutcome: { effectKey: 'outcome', kind: 'driver-progress-observed', playbackGeneration: 1,
          playedFrames: 480, ownerClientId: 1, ownerGeneration: 1, ownerProcessId: 2,
          committedFrameCounterBefore: '10', committedFrameCounterAfter: '490',
          committedFramesObserved: '480', confirmation: 'payload-uncorrelated' },
        translationOutcomes: { en: { kind: 'failed', retryable: true, reason: 'rate-limited' } }
      }]}
      meetingLang="en" myLang="ja" listening={false} onPaneMenu={() => undefined}
    />)
    expect(screen.getByText('driver進行を観測(payload送出は未確認)')).toBeTruthy()
    expect(screen.getByText('English訳失敗(rate-limited, retryable=true)')).toBeTruthy()
  })
})
