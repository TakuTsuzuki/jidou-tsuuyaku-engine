import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings, type SettingsPatch } from '@shared/types'
import { createApplicationSelection } from '../src/shared/languageProfile'
import { LanguageController } from '../src/main/language/LanguageController'
import { LanguageRuntimeCoordinator, type PreparedLocalCapability } from '../src/main/language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'
import { catalogFixture } from './fixtures/languageCatalog'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({ SettingsLanguageEditor: () => null }))
vi.mock('@edition/renderer', async () => ({
  EditionCredentialSettings: (await import('../src/renderer/src/personal/edition')).EditionCredentialSettings
}))
import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

afterEach(() => { delete window.cockpit })

it('S66 accepts a corrected explicit credential after a value-specific save rejection', async () => {
  const { openaiApiKey: _key, ...plain } = DEFAULT_SETTINGS
  const safe: SafeSettings = { ...plain, hasOpenaiKey: false }
  const saveSettings = vi.fn(async (patch: SettingsPatch) => {
    // Same bound as main-process parseSettingsPatch; no real credential or storage.
    if ((patch.openaiApiKey?.length ?? 0) > 16_384) throw new Error('invalid_settings_patch')
    return { ...safe, hasOpenaiKey: !!patch.openaiApiKey }
  })
  window.cockpit = { getSettings: async () => safe, saveSettings } as never
  render(<SettingsModal deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }} onClose={() => {}} onOpenBilling={() => {}} />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'アカウント' }))
  const input = screen.getByPlaceholderText('未設定')
  fireEvent.change(input, { target: { value: 'x'.repeat(16_385) } })
  await user.click(screen.getByRole('button', { name: 'APIキーを保存' }))
  await screen.findByText('設定を保存できませんでした。')

  fireEvent.change(input, { target: { value: 'synthetic-corrected-key' } })
  await user.click(screen.getByRole('button', { name: 'APIキーを保存' }))
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2))
  expect(saveSettings.mock.calls[1][0].openaiApiKey === 'synthetic-corrected-key').toBe(true)
})

it('LF-16 cancels first preparation without publishing its late resource and can restart the saved pair', async () => {
  const owner = new LanguageController({ write: async () => {} }, catalogFixture)
  const selection = createApplicationSelection(
    { myLanguage: 'ja', meetingLanguage: 'en' }, 'consecutive', 'local',
    { local: true, cloud: false }, catalogFixture
  )
  let release!: (prepared: PreparedLocalCapability) => void
  const pending = new Promise<PreparedLocalCapability>(resolve => { release = resolve })
  const stale = { publish: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const current = { publish: vi.fn(async () => {}), close: vi.fn(async () => {}) }
  const prepareLocal = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(current)
  const runtime = new LanguageRuntimeCoordinator(owner, {
    select: () => selection,
    prepareLocal,
    boundary: new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'idle', waitUntilIdle: async () => {},
      stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
      drainCommittedLive: async () => {}, applySelection: async () => {}, liveIntent: () => ({ stillOn: () => true }), resumeLive: async () => {}
    }),
    setCloudAttempt: async () => true, log: () => {}, publish: () => {}
  })
  const first = runtime.changeSelection({ expectedSnapshotRevision: 0, selection })
  await waitFor(() => expect(prepareLocal).toHaveBeenCalledOnce())
  await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: null }, 1)
  await act(async () => { release(stale); await first })
  expect(stale.publish).not.toHaveBeenCalled()
  expect(stale.close).toHaveBeenCalledOnce()
  expect(owner.snapshot.pending).toBeNull()
  expect(owner.snapshot.committed).toBeNull()

  await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'en' }, 2)
  expect(current.publish).toHaveBeenCalledOnce()
  expect(owner.snapshot.committed?.pair.meetingLanguage).toBe('en')
  expect(owner.snapshot.pending).toBeNull()
})
