import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MinutesPanel, minutesToMarkdown } from '../src/renderer/src/components/MinutesPanel'

describe('S49-2 議事録の記述粒度', () => {
  it('いまの論点・主張・決定・アクション・問いのすべてに根拠話者を表示する', () => {
    const markdown = minutesToMarkdown({
      currentIssue: '現在の論点',
      currentIssueSpeaker: 'S2',
      points: [{ speaker: 'S1', text: '主張' }],
      decisions: [{ speaker: 'S2', text: '決定' }],
      actionItems: [{ speaker: 'me', text: '作業' }],
      openQuestions: [{ speaker: 'S?', text: '問い' }]
    })

    expect(markdown).toContain('相手 2: 現在の論点')
    expect(markdown).toContain('相手 1: 主張')
    expect(markdown).toContain('相手 2: 決定')
    expect(markdown).toContain('自分: 作業')
    expect(markdown).toContain('相手: 問い')
    expect(markdown).not.toContain('S?')
  })

  it('英語コピーは見出し・未要約状態も英語にする', () => {
    const markdown = minutesToMarkdown({ currentIssue: 'Budget', points: [], decisions: [], openQuestions: [], unavailableSourceCount: 2 }, 'en')
    expect(markdown).toContain('## Current topic')
    expect(markdown).toContain('2 statements are not summarized')
    expect(markdown).not.toContain('いまの論点')
  })

  it('要約と展開式原文、失敗の状態を区別する', () => {
    render(<MinutesPanel live={{ currentIssue: '予算', points: [{ speaker: '', title: '予算', text: '予算: 次回に上限を相談する。', sources: [{ segmentId: 'x', speaker: 'S1', startMs: 65000, text: '予算はまだ決めていません。' }] }], decisions: [], openQuestions: [], unavailableSourceCount: 1 }} viewingMinutesMd={null} viewingTitle={null} canExport={false} exporting={false} onExport={vi.fn()} refreshing={false} detail="standard" onDetailChange={vi.fn()} onRefresh={vi.fn()} onPaneMenu={vi.fn()} onHide={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('1件')
    expect(screen.getByText('次回に上限を相談する。')).toBeVisible()
    expect(screen.getByText('元の発言を確認').closest('details')).not.toHaveAttribute('open')
    expect(screen.getByText('1:05')).toBeInTheDocument()
  })

  it('簡潔・標準・詳細を1タップで選択して再生成できる', async () => {
    const onDetailChange = vi.fn()
    render(
      <MinutesPanel
        live={null}
        viewingMinutesMd={null}
        viewingTitle={null}
        canExport={false}
        exporting={false}
        onExport={vi.fn()}
        refreshing={false}
        detail="standard"
        onDetailChange={onDetailChange}
        onRefresh={vi.fn()}
        onPaneMenu={vi.fn()}
        onHide={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: '詳細議事録' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '詳細' }))
    expect(onDetailChange).toHaveBeenCalledOnce()
    expect(onDetailChange).toHaveBeenCalledWith('detailed')
  })
})
