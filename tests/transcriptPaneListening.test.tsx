import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptPane } from '../src/renderer/src/components/TranscriptPane'
import type { TranscriptDisplayPreferences, TranscriptSegment } from '@shared/types'

const defaultDisplay: TranscriptDisplayPreferences = {
  format: 'translated_with_original', speakers: 'both'
}

describe('S3/S26: 発言ログの開始状態', () => {
  it('開始後の空画面は未開始案内を残さず、聞き取り中であることを伝える', () => {
    render(
      <TranscriptPane
        segments={[]}
        meetingLang="en"
        myLang="ja"
        listening
        display={defaultDisplay}
        onDisplayChange={() => undefined}
        onPaneMenu={() => undefined}
      />
    )

    expect(screen.getByText(/聞き取り中です/u)).toBeTruthy()
    expect(screen.queryByText(/「● 開始」で聞き取りを始めます/u)).toBeNull()
  })

  it('terminal outcomeを発言ログへ表示しない(2026-08-30裁定: 内部観測専用)', () => {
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
      display={defaultDisplay} onDisplayChange={() => undefined}
    />)
    expect(screen.getByText('確認')).toBeTruthy()
    expect(screen.queryByText(/driver進行/)).toBeNull()
    expect(screen.queryByText(/訳失敗/)).toBeNull()
    expect(document.querySelector('[data-terminal-outcomes]')).toBeNull()
  })

  it('表示形式と発話者を直交する2つの名前付きcontrolとして表示する', () => {
    render(<TranscriptPane segments={[]} meetingLang="en" myLang="ja" listening={false}
      display={defaultDisplay} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
    expect(within(screen.getByRole('group', { name: '発言ログの表示形式' }))
      .getAllByRole('button').map((button) => button.textContent)).toEqual(['訳＋原文', '原文'])
    expect(within(screen.getByRole('group', { name: '発言ログの発話者' }))
      .getAllByRole('button').map((button) => button.textContent)).toEqual(['両方', '相手のみ', '自分のみ'])
    expect(screen.queryByRole('button', { name: '併記' })).toBeNull()
  })

  it('発話者filterは保持した両laneのうち表示だけを切り替える', async () => {
    const user = userEvent.setup()
    const segments: TranscriptSegment[] = [
      { id: 'remote', speaker: 'S1', lang: 'en', text: 'Remote original', isFinal: true,
        startMs: 0, translations: { ja: '相手訳' } },
      { id: 'me', speaker: 'me', lang: 'ja', text: '自分原文', isFinal: true,
        startMs: 1_000, translations: { en: 'My translation' } }
    ]
    const Harness = (): React.JSX.Element => {
      const [display, setDisplay] = useState(defaultDisplay)
      return <TranscriptPane segments={segments} meetingLang="en" myLang="ja" listening
        display={display} onDisplayChange={setDisplay} onPaneMenu={() => undefined} />
    }
    render(<Harness />)
    expect(screen.getByText('Remote original')).toBeTruthy()
    expect(screen.getByText('自分原文')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '相手のみ' }))
    expect(screen.getByText('Remote original')).toBeTruthy()
    expect(screen.queryByText('自分原文')).toBeNull()
    await user.click(screen.getByRole('button', { name: '自分のみ' }))
    expect(screen.queryByText('Remote original')).toBeNull()
    expect(screen.getByText('自分原文')).toBeTruthy()
  })
})

describe('S66-2 失敗した訳は発言ログで見え、一操作で同じsegmentだけ再試行できる', () => {
  const failedSegment = (): TranscriptSegment => ({
    id: 'seg-zh-1', speaker: 'S1', lang: 'zh', text: '我们明天再讨论。', isFinal: true, startMs: 0, endMs: 900,
    translationStates: { ja: 'failed' },
    translationOutcomes: { ja: { kind: 'failed', retryable: true, reason: 'rate-limited' } }
  })

  it('failed行は短い理由と「再試行」を持ち、再試行はsegment id×言語でmainへ渡す(zh→ja)', async () => {
    const user = userEvent.setup()
    const retryTranslation = vi.fn(async () => ({ kind: 'retry', segmentId: 'seg-zh-1', lang: 'ja' }))
    window.cockpit = { retryTranslation } as unknown as Window['cockpit']
    try {
      render(<TranscriptPane segments={[failedSegment()]} meetingLang="zh" myLang="ja" listening
        display={defaultDisplay} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
      const failed = screen.getByRole('status', { name: '訳の生成に失敗' })
      expect(failed).toHaveTextContent('混雑のため訳せませんでした')
      expect(screen.getByText('我们明天再讨论。')).toBeVisible()
      await user.click(within(failed).getByRole('button', { name: '再試行' }))
      expect(retryTranslation).toHaveBeenCalledWith('seg-zh-1', 'ja')
    } finally {
      delete window.cockpit
    }
  })

  it('原文だけの表示形式では失敗行を出さない', () => {
    render(<TranscriptPane segments={[failedSegment()]} meetingLang="zh" myLang="ja" listening
      display={{ format: 'original', speakers: 'both' }} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
    expect(screen.queryByRole('status', { name: '訳の生成に失敗' })).toBeNull()
  })
})
