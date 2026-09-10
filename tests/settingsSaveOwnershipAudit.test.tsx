import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings, type SettingsPatch } from '@shared/types'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({ SettingsLanguageEditor: () => null }))
vi.mock('@edition/renderer', async () => ({
  EditionCredentialSettings: (await import('../src/renderer/src/personal/edition')).EditionCredentialSettings
}))
import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

afterEach(() => { delete window.cockpit })

it('S66 keeps a newer confirmation preference when an earlier autosave fails', async () => {
  const { openaiApiKey: _key, ...plain } = DEFAULT_SETTINGS
  let saved: SafeSettings = { ...plain, hasOpenaiKey: false }
  let failFirst!: (error: Error) => void
  const first = new Promise<SafeSettings>((_, reject) => { failFirst = reject })
  const saveSettings = vi.fn(async (patch: SettingsPatch) => {
    if (saveSettings.mock.calls.length === 1) return first
    saved = { ...saved, ...patch }
    return saved
  })
  window.cockpit = { getSettings: async () => saved, saveSettings } as never
  render(<SettingsModal deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }} onClose={() => {}} onOpenBilling={() => {}} />)
  const user = userEvent.setup()
  const confirmation = await screen.findByRole('checkbox', { name: /クラウド利用前に確認/u })
  await user.click(confirmation) // false, in flight
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1))
  await user.click(confirmation) // true, supersedes the unsaved false value
  expect(saveSettings).toHaveBeenCalledTimes(1)
  await act(async () => { failFirst(new Error('synthetic disk failure')) })
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(saved.confirmBeforeBoost).toBe(true))
  const checkedAfterSecondSave = (confirmation as HTMLInputElement).checked
  await user.click(screen.getByRole('button', { name: '設定を閉じる' }))
  expect(saveSettings).toHaveBeenCalledTimes(2)
  expect(saveSettings.mock.calls[1][0]).toEqual({ confirmBeforeBoost: true })
  expect({ checkedAfterSecondSave, finalPersistedValue: saved.confirmBeforeBoost }).toEqual({ checkedAfterSecondSave: true, finalPersistedValue: true })
})

it('S66 keeps credential availability unconfirmed until the shared save succeeds', async () => {
  const { openaiApiKey: _key, ...plain } = DEFAULT_SETTINGS
  const safe: SafeSettings = { ...plain, hasOpenaiKey: false }
  let acknowledge!: (settings: SafeSettings) => void
  const first = new Promise<SafeSettings>(resolve => { acknowledge = resolve })
  const saveSettings = vi.fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce(safe)
  window.cockpit = { getSettings: async () => safe, saveSettings } as never
  render(<SettingsModal deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }} onClose={() => {}} onOpenBilling={() => {}} />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'アカウント' }))
  const input = screen.getByPlaceholderText('未設定')
  await user.type(input, 'synthetic-test-credential')
  await user.click(screen.getByRole('button', { name: 'APIキーを保存' }))
  await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce())
  expect(screen.queryByRole('button', { name: 'APIキーを解除' })).toBeNull()
  await act(async () => { acknowledge({ ...safe, hasOpenaiKey: true }) })
  const remove = await screen.findByRole('button', { name: 'APIキーを解除' })
  expect(input).toHaveValue('')
  await user.click(remove)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'APIキーを解除' })).toBeNull())
  expect(saveSettings.mock.calls.map(([patch]) => patch)).toEqual([
    { openaiApiKey: 'synthetic-test-credential' }, { openaiApiKey: '' }
  ])
})
