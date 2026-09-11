import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { InterpretButton } from '../src/renderer/src/components/InterpretButton'

describe('InterpretButton user-facing copy', () => {
  it('S31 supports keyboard and pointer activation exactly once through the surface callback', async () => {
    const action = vi.fn()
    render(<InterpretButton phase="idle" pttKey="none" pttReady={false} onAction={action} />)
    const button = screen.getByRole('button')
    button.focus()
    await userEvent.setup().keyboard('{Enter}')
    expect(action).toHaveBeenCalledExactlyOnceWith('tap')
    fireEvent.pointerDown(button)
    fireEvent.pointerUp(button)
    fireEvent.click(button, { detail: 1 })
    expect(action).toHaveBeenCalledTimes(2)
  })

  it('S31 cancels a pointer gesture without sending when capture is lost', () => {
    const action = vi.fn()
    render(<InterpretButton phase="idle" pttKey="none" pttReady={false} onAction={action} />)
    fireEvent.pointerDown(screen.getByRole('button'))
    fireEvent.pointerCancel(screen.getByRole('button'))
    expect(action).not.toHaveBeenCalled()
  })
  it('names the idle action explicitly as consecutive interpretation', () => {
    render(<InterpretButton phase="idle" pttKey="fn" pttReady />)
    const button = screen.getByRole('button', { name: /逐次通訳する/u })
    expect(button).toHaveAttribute('title', expect.stringContaining('クリックで逐次通訳を開始'))
    expect(button).toHaveAccessibleName(expect.stringContaining('クリックで逐次通訳を開始'))
  })

  it('keeps recording, translating, speaking, and live semantics intact', () => {
    const view = render(<InterpretButton phase="recording" pttKey="fn" pttReady />)
    expect(screen.getByRole('button', { name: /話し終えたら押す/u })).toHaveAttribute('aria-pressed', 'true')
    view.rerender(<InterpretButton phase="translating" pttKey="fn" pttReady />)
    expect(screen.getByRole('button', { name: /翻訳中/u })).toBeDisabled()
    view.rerender(<InterpretButton phase="speaking" pttKey="fn" pttReady />)
    expect(screen.getByRole('button', { name: /中断/u })).not.toBeDisabled()
    view.rerender(<InterpretButton phase="live" pttKey="fn" pttReady />)
    expect(screen.getByRole('button')).toBeDisabled()
    expect(screen.getByRole('button')).toHaveAttribute('title', expect.stringContaining('同時通訳中'))
  })
})
