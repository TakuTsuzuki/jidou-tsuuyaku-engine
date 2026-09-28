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

it('S75-3 設定の「会議」で、通話の始まりに議事録を取るか聞くのを既定 ON で示し、切り替えを保存する', async () => {
  const { openaiApiKey: _secret, ...plain } = DEFAULT_SETTINGS
  let saved: SafeSettings = { ...plain, hasOpenaiKey: false }
  const saveSettings = vi.fn(async (patch: SettingsPatch) => {
    saved = { ...saved, ...patch }
    return saved
  })
  window.cockpit = { getSettings: async () => saved, saveSettings } as never
  render(<SettingsModal
    deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
    onClose={() => {}}
    onOpenBilling={() => {}}
  />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: '会議' }))
  const toggle = await screen.findByRole('switch', { name: '会議が始まったら議事録を取るか聞く' })
  expect(toggle).toBeChecked()
  expect(toggle).toHaveAccessibleDescription(/マイクと音声出力を同時に使う.*10秒.*音声の中身は聞きません.*Aqua Voice/u)
  await user.click(toggle)
  await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ meetingCallPrompt: false }))
  expect(toggle).not.toBeChecked()
})
