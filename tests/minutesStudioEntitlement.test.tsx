import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MinutesPanel } from '../src/renderer/src/components/MinutesPanel'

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
})
