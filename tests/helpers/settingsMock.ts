import { vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings, type UserSettings } from '@shared/types'

/**
 * src/main/settings のモック(electron.app非依存でテストを回すため)。
 * `vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))`
 */
export const loadSettings = vi.fn((): UserSettings => ({ ...DEFAULT_SETTINGS }))
export const saveSettings = vi.fn()
export const applyToEnv = vi.fn()

export function toSafeSettings(s: UserSettings): SafeSettings {
  const { openaiApiKey, deepgramApiKey, ...rest } = s
  return {
    ...rest,
    hasOpenaiKey: openaiApiKey.trim().length > 0,
    hasDeepgramKey: deepgramApiKey.trim().length > 0
  }
}

export function resetSettingsMock(over: Partial<UserSettings> = {}): void {
  loadSettings.mockReset().mockImplementation(() => ({ ...DEFAULT_SETTINGS, ...over }))
  saveSettings.mockReset()
  applyToEnv.mockReset()
}
