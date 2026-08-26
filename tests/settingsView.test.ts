import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { toSafeSettings } from '../src/main/settings'

describe('S2-9: SafeSettings(APIキーはmainプロセスのみ)', () => {
  it('APIキーの実値を含まず、設定済みフラグだけを返す', () => {
    const safe = toSafeSettings({ ...DEFAULT_SETTINGS, openaiApiKey: 'sk-secret' })

    expect(safe).not.toHaveProperty('openaiApiKey')
    expect(safe.hasOpenaiKey).toBe(true)
    expect(JSON.stringify(safe)).not.toContain('sk-secret')
  })

  it('空白のみのキーは未設定として扱う', () => {
    const safe = toSafeSettings({ ...DEFAULT_SETTINGS, openaiApiKey: '   ' })
    expect(safe.hasOpenaiKey).toBe(false)
  })

  it('キー以外の設定値はそのまま引き継ぐ', () => {
    const safe = toSafeSettings({
      ...DEFAULT_SETTINGS,
      myLang: 'en',
      meetingLang: 'zh'
    } as typeof DEFAULT_SETTINGS & { myLang: string; meetingLang: string })
    expect(safe).not.toHaveProperty('myLang')
    expect(safe).not.toHaveProperty('meetingLang')
    expect(safe.meetingBrief).toEqual(DEFAULT_SETTINGS.meetingBrief)
  })
})
