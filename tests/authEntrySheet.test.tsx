import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AuthEntrySheet } from '../src/renderer/src/components/AuthEntrySheet'

describe("Cloud AuthEntrySheet", () => {
  it('ブラウザログインを1 CTAで開き、戻り後に同じintentの再判定へ進む', async () => {
    const user = userEvent.setup()
    const onOpenBrowser = vi.fn(async () => true)
    const onCheckAuthenticated = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const onAuthenticated = vi.fn(async () => undefined)
    render(<AuthEntrySheet
      onOpenBrowser={onOpenBrowser}
      onCheckAuthenticated={onCheckAuthenticated}
      onAuthenticated={onAuthenticated}
      onClose={() => undefined}
    />)

    expect(screen.getByText(/端末内処理はログインなしで使え/u)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'ブラウザでログイン' }))
    expect(onOpenBrowser).toHaveBeenCalledOnce()
    expect(await screen.findByText('ブラウザから戻るのを待っています…')).toBeVisible()
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce(), { timeout: 2_500 })
  })

  it('戻り待ち中でもcancelでdead endからLocalへ戻れる', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<AuthEntrySheet
      onOpenBrowser={async () => true}
      onCheckAuthenticated={async () => false}
      onAuthenticated={async () => undefined}
      onClose={onClose}
    />)

    await user.click(screen.getByRole('button', { name: 'ブラウザでログイン' }))
    await user.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
