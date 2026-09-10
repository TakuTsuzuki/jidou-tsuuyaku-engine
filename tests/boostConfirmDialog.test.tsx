import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BoostConfirmDialog } from '../src/renderer/src/components/BoostConfirmDialog'

describe("クラウド確認", () => {
  it('クラウド送信・利用枠・同時通訳を確定前に同時に説明する', async () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<BoostConfirmDialog onConfirm={onConfirm} onClose={onClose} />)

    expect(screen.getByRole('dialog', { name: 'クラウドを使いますか？' })).toBeVisible()
    expect(screen.getByText(/音声と会議内容をクラウドへ送信/u)).toBeVisible()
    expect(screen.getByText(process.env.JIDO_EDITION === 'commercial' ? /クラウド利用枠を消費/u : /OpenAIから直接請求/u)).toBeVisible()
    expect(screen.getByText(/同時通訳/u)).toBeVisible()

    await user.click(screen.getByRole('checkbox', { name: /次回からこの確認を省略/u }))
    await user.click(screen.getByRole('button', { name: 'この会議で使う' }))
    expect(onConfirm).toHaveBeenCalledWith(true)
  })

  it('Escapeでキャンセルできる', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<BoostConfirmDialog onConfirm={() => undefined} onClose={onClose} />)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('同時通訳から来た意図を確認操作まで保つ', () => {
    render(<BoostConfirmDialog intent="simultaneous" onConfirm={() => undefined} onClose={() => undefined} />)
    expect(screen.getByRole('dialog', { name: '同時通訳を開始' })).toBeVisible()
    expect(screen.getByRole('button', { name: '同時通訳を開始' })).toBeVisible()
  })

  it('OpenAI APIの学習利用を既定値として正確に表示する', () => {
    render(<BoostConfirmDialog onConfirm={() => undefined} onClose={() => undefined} />)
    expect(screen.getByText('OpenAI APIへ送信された会議データは、既定ではAIモデルの学習に使われません。')).toBeVisible()
  })
})
