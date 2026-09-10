import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS, type SafeSettings, type SettingsPatch } from '@shared/types'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => null
}))
vi.mock('@edition/renderer', () => ({ EditionCredentialSettings: () => null }))

import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

afterEach(() => { delete window.cockpit })

it('S60-6/S61-3 keeps the indicator preference across Settings openings and supports keyboard toggling', async () => {
  const { openaiApiKey: _secret, ...plain } = DEFAULT_SETTINGS
  let saved: SafeSettings = { ...plain, hasOpenaiKey: false }
  const saveSettings = vi.fn(async (patch: SettingsPatch) => {
    saved = { ...saved, ...patch }
    return saved
  })
  window.cockpit = { getSettings: async () => saved, saveSettings } as never
  const settings = <SettingsModal
    deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
    onClose={() => {}}
    onOpenBilling={() => {}}
  />
  const first = render(settings)
  const user = userEvent.setup()
  const indicator = await screen.findByRole('switch', { name: '会議中のインジケーター' })
  expect(indicator).toBeChecked()
  expect(indicator).toHaveAccessibleDescription('会議中は画面右下に表示します。')
  expect(saveSettings).not.toHaveBeenCalled()

  await user.click(indicator)
  await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ showMeetingIndicator: false }))
  first.unmount()
  render(settings)
  const reopened = await screen.findByRole('switch', { name: '会議中のインジケーター' })
  expect(reopened).not.toBeChecked()
  // Finish initial focus placement before testing keyboard activation.
  await waitFor(() => expect(screen.getByRole('heading', { name: '設定' })).toHaveFocus())
  reopened.focus()
  await user.keyboard(' ')
  await waitFor(() => expect(saveSettings).toHaveBeenLastCalledWith({ showMeetingIndicator: true }))
  expect(reopened).toBeChecked()
  expect(saveSettings).toHaveBeenCalledTimes(2)
})
