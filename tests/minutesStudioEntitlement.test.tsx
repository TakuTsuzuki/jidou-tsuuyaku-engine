import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MinutesPanel } from '../src/renderer/src/components/MinutesPanel'
import { useMinutesStudioEntitlement } from '../src/renderer/src/billing/useMinutesStudioEntitlement'

const paidFacts = vi.hoisted(() => ({ monthlyActive: false }))
vi.mock('@edition/renderer', () => ({ createEditionBillingGateway: () => ({ kind: 'personal' }) }))
vi.mock('../src/renderer/src/onedari/host', () => ({ readPaidFacts: () => paidFacts }))

function renderSavedMinutes(enabled: boolean, onOpenPowerUp = vi.fn()) {
  render(<MinutesPanel
    live={null}
    viewingMinutesMd="# 議事録"
    viewingTitle="zh-Hans 会議"
    canExport={false}
    exporting={false}
    onExport={() => undefined}
    refreshing={false}
    detail="standard"
    onDetailChange={() => undefined}
    onRefresh={() => undefined}
    onPaneMenu={() => undefined}
    onHide={() => undefined}
    minutesStudioEnabled={enabled}
    onOpenPowerUp={onOpenPowerUp}
  />)
  return onOpenPowerUp
}

describe('S74-5 閲覧モードの確定導線', () => {
  it('未課金はパワーアップ導線を開き、課金済みは placeholder の no-op にする', async () => {
    const user = userEvent.setup()
    const openPowerUp = renderSavedMinutes(false)
    await user.click(screen.getByRole('button', { name: 'パワーアップで使えます' }))
    expect(openPowerUp).toHaveBeenCalledOnce()

    document.body.innerHTML = ''
    const paidOpenPowerUp = renderSavedMinutes(true)
    await user.click(screen.getByRole('button', { name: '確定' }))
    expect(paidOpenPowerUp).not.toHaveBeenCalled()
  })

  it('Personal は storage 変更で paid facts を再読する', async () => {
    paidFacts.monthlyActive = false
    const { result } = renderHook(useMinutesStudioEntitlement)
    expect(result.current.enabled).toBe(false)
    paidFacts.monthlyActive = true
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'jido.onedari.paidFacts' })))
    await waitFor(() => expect(result.current.enabled).toBe(true))
  })
})
