import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CommercialAccountSettings } from '../src/renderer/src/commercial/account'

const signedIn = {
  signedIn: true,
  profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null }
}

function installCockpit(redeem: ReturnType<typeof vi.fn>) {
  window.cockpit = {
    commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialRefreshAccount: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialQuota: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        balanceJpy: 1_000,
        estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
        warnLevel: null,
        computedAt: '2026-08-29T00:00:00Z',
        expiryFacts: []
      }
    }),
    commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    commercialRedeemAdmission: redeem,
    on: vi.fn().mockReturnValue(() => undefined)
  } as never
}

afterEach(() => {
  delete window.cockpit
})

describe('Q22 campaign token renderer consumer', () => {
  it('tokenをrendererに保存せずmain IPCへ1回送信し、成功後に破棄する', async () => {
    const token = 't'.repeat(43)
    const redeem = vi.fn().mockResolvedValue({ ok: true, value: { admitted: true, idempotent: false } })
    installCockpit(redeem)
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)

    const field = await screen.findByLabelText('招待トークン')
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveAttribute('autocomplete', 'off')
    await user.type(field, token)
    await user.click(screen.getByRole('button', { name: '招待を確認する' }))

    await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1))
    expect(redeem).toHaveBeenCalledWith(token)
    expect(field).toHaveValue('')
    expect(await screen.findByRole('status')).toHaveTextContent('招待の確認が完了しました')
  })

  it.each([
    ['admission_token_invalid', '招待トークンが無効です'],
    ['admission_campaign_inactive', '招待トークンを利用できません'],
    ['admission_capacity_reached', '今回の受付枠は満員です']
  ])('%sをraw server detailなしの固定copyで表示する', async (code, title) => {
    const redeem = vi.fn().mockResolvedValue({ ok: false, code })
    installCockpit(redeem)
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)

    const field = await screen.findByLabelText('招待トークン')
    await user.type(field, 't'.repeat(43))
    await user.click(screen.getByRole('button', { name: '招待を確認する' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(title)
    expect(field).toHaveValue('')
  })
})

describe('commercial support/account lifecycle renderer consumer', () => {
  it('support入力をtyped APIへ渡し、ticket状態を同じ導線で再確認する', async () => {
    installCockpit(vi.fn())
    const create = vi.fn().mockResolvedValue({
      ok: true, value: { ticketId: '00000000-0000-4000-8000-000000000001', state: 'open' }
    })
    const status = vi.fn().mockResolvedValue({
      ok: true, value: { ticketId: '00000000-0000-4000-8000-000000000001', state: 'in_progress' }
    })
    Object.assign(window.cockpit!, {
      commercialSupportCreate: create,
      commercialSupportStatus: status,
      commercialAccountExport: vi.fn(), commercialAccountDelete: vi.fn(), commercialAccountDeleteCancel: vi.fn()
    })
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)
    await user.type(await screen.findByLabelText('連絡先'), 'user@example.jp')
    await user.type(screen.getByLabelText('問い合わせ内容'), '購入状態を確認したい')
    await user.click(screen.getByRole('button', { name: 'チケットを作成' }))
    expect(create).toHaveBeenCalledWith({
      contact: 'user@example.jp', severity: 'normal', summary: '購入状態を確認したい'
    })
    expect(await screen.findByRole('status')).toHaveTextContent('open')
    await user.click(screen.getByRole('button', { name: '状態を更新' }))
    expect(status).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001')
    expect(await screen.findByRole('status')).toHaveTextContent('in_progress')
  })

  it('cloud account deleteはlocal meeting残置copyとtyped confirmationを維持する', async () => {
    installCockpit(vi.fn())
    const remove = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        requestId: '00000000-0000-4000-8000-000000000002',
        cancelUntil: '2026-09-05T00:00:00Z', purgeDueAt: '2026-09-28T00:00:00Z'
      }
    })
    Object.assign(window.cockpit!, {
      commercialSupportCreate: vi.fn(), commercialSupportStatus: vi.fn(),
      commercialAccountExport: vi.fn(), commercialAccountDelete: remove, commercialAccountDeleteCancel: vi.fn()
    })
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)
    expect(await screen.findByText(/クラウドアカウントを削除しても、このMacの会議履歴は削除されません/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'アカウント削除を要求' }))
    expect(remove).toHaveBeenCalledWith('delete-account')
    expect(await screen.findByRole('status')).toHaveTextContent('削除要求を受け付けました')
  })
})
