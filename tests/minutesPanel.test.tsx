import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MinutesPanel } from '../src/renderer/src/components/MinutesPanel'

describe('S49-2 議事録の記述粒度', () => {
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

    expect(screen.getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '詳細' }))
    expect(onDetailChange).toHaveBeenCalledOnce()
    expect(onDetailChange).toHaveBeenCalledWith('detailed')
  })
})
