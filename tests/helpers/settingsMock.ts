import { vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings, type UserSettings } from '@shared/types'

/**
 * src/main/settings のモック(electron.app非依存でテストを回すため)。
 * `vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))`
 */
export const loadSettings = vi.fn((): UserSettings => ({ ...DEFAULT_SETTINGS }))
export const loadLegacyLanguageSettings = vi.fn((): Record<string, unknown> => ({}))
export const saveSettings = vi.fn()
export const applyToEnv = vi.fn()

export function toSafeSettings(s: UserSettings): SafeSettings {
  const { openaiApiKey, ...rest } = s
  return { ...rest, hasOpenaiKey: openaiApiKey.trim().length > 0 }
}

export function resetSettingsMock(over: Partial<UserSettings> = {}): void {
  loadSettings.mockReset().mockImplementation(() => ({ ...DEFAULT_SETTINGS, ...over }))
  loadLegacyLanguageSettings.mockReset().mockReturnValue({})
  saveSettings.mockReset()
  applyToEnv.mockReset()
}
