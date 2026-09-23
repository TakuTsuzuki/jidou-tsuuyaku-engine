import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptPane } from '../src/renderer/src/components/TranscriptPane'
import type { TranscriptDisplayPreferences, TranscriptSegment } from '@shared/types'

const defaultDisplay: TranscriptDisplayPreferences = {
  format: 'translated_with_original', speakers: 'both', grouping: 'utterance'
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
      display={{ format: 'original', speakers: 'both', grouping: 'utterance' }} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
    expect(screen.queryByRole('status', { name: '訳の生成に失敗' })).toBeNull()
  })
})

describe('S77-1: 発言をまとめて表示(turn)', () => {
  const segments: TranscriptSegment[] = [
    { id: 'r1', speaker: 'S1', lang: 'en', text: 'First sentence.', isFinal: true, startMs: 0, endMs: 1_000,
      translations: { ja: '最初の文。' } },
    { id: 'r2', speaker: 'S1', lang: 'en', text: 'Second one.', isFinal: true, startMs: 1_200, endMs: 2_000,
      translations: { ja: '二つ目。' }, translationStates: { ja: 'running' } },
    { id: 'r3', speaker: 'S1', lang: 'en', text: 'and then', isFinal: false, startMs: 2_100 },
    { id: 'm1', speaker: 'me', lang: 'ja', text: 'なるほど。', isFinal: true, startMs: 3_000, endMs: 3_500,
      translations: { en: 'I see.' } }
  ]

  it('既定(utterance)は発話ごとに1行、turnでは同じ話者の続けての発話が1つの段落になる', () => {
    const { rerender } = render(<TranscriptPane segments={segments} meetingLang="en" myLang="ja" listening
      display={defaultDisplay} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
    expect(document.querySelectorAll('.segment').length).toBe(4)
    expect(document.querySelectorAll('.segment.turn').length).toBe(0)

    rerender(<TranscriptPane segments={segments} meetingLang="en" myLang="ja" listening
      display={{ ...defaultDisplay, grouping: 'turn' }} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
    const turns = document.querySelectorAll('.segment.turn')
    expect(turns.length).toBe(2)
    expect(turns[0].getAttribute('data-turn-id')).toBe('r1')
    // 上段=訳(暫定は暫定のまま)、下段=原文(partialはグレーのまま末尾へ)
    const paragraphs = turns[0].querySelectorAll('.turn-line')
    expect(paragraphs.length).toBe(2)
    expect(paragraphs[0].textContent).toBe('最初の文。二つ目。')
    expect(paragraphs[0].querySelector('[data-seg-id="r2"] .provisional-line')).not.toBeNull()
    expect(paragraphs[1].textContent).toBe('First sentence. Second one. and then')
    expect(paragraphs[1].querySelector('[data-seg-id="r3"] .partial-line')).not.toBeNull()
    // 話者ラベルは段落ごとに1つ
    expect(turns[0].querySelectorAll('.speaker').length).toBe(1)
    expect(turns[1].querySelectorAll('.turn-line')[0].textContent).toBe('I see.')
  })

  it('turnでも生成中と失敗(再試行)は発話単位のまま段落内に出る', async () => {
    const user = userEvent.setup()
    const retryTranslation = vi.fn(async () => ({ kind: 'retry', segmentId: 'f1', lang: 'ja' }))
    window.cockpit = { retryTranslation } as unknown as Window['cockpit']
    try {
      render(<TranscriptPane segments={[
        { id: 'p1', speaker: 'S1', lang: 'en', text: 'Pending.', isFinal: true, startMs: 0, endMs: 500,
          translationStates: { ja: 'queued' } },
        { id: 'f1', speaker: 'S1', lang: 'en', text: 'Failed.', isFinal: true, startMs: 600, endMs: 1_000,
          translationStates: { ja: 'failed' }, translationOutcomes: { ja: { kind: 'failed', retryable: true, reason: 'rate-limited' } } }
      ]} meetingLang="en" myLang="ja" listening
        display={{ ...defaultDisplay, grouping: 'turn' }} onDisplayChange={() => undefined} onPaneMenu={() => undefined} />)
      expect(document.querySelectorAll('.segment.turn').length).toBe(1)
      expect(screen.getByText('(翻訳を生成中…)')).toBeTruthy()
      const failed = screen.getByRole('status', { name: '訳の生成に失敗' })
      await user.click(within(failed).getByRole('button', { name: '再試行' }))
      expect(retryTranslation).toHaveBeenCalledWith('f1', 'ja')
    } finally {
      delete window.cockpit
    }
  })

  it('turnの段落内の発話を右クリックすると、その発話だけのメニューになる', async () => {
    const user = userEvent.setup()
    const onPaneMenu = vi.fn()
    render(<TranscriptPane segments={segments} meetingLang="en" myLang="ja" listening
      display={{ ...defaultDisplay, grouping: 'turn' }} onDisplayChange={() => undefined} onPaneMenu={onPaneMenu} />)
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('二つ目。') })
    expect(onPaneMenu).toHaveBeenCalledWith({ original: 'Second one.', full: '相手 1: Second one.\n二つ目。' })
  })
})
