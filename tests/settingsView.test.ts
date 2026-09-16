import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, USER_SETTINGS_KEYS } from '@shared/types'
import { isCredentialShapedSettingsKey, toSafeSettings } from '../src/main/settings'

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

  it('S55-5: UserSettingsに無いprovider credentialはrendererへ渡さない(旧buildの平文キー)', () => {
    const safe = toSafeSettings({
      ...DEFAULT_SETTINGS,
      cartesiaApiKey: 'sk_car_secret',
      deepgramApiKey: 'dg_secret'
    } as typeof DEFAULT_SETTINGS & { cartesiaApiKey: string; deepgramApiKey: string })

    expect(safe).not.toHaveProperty('cartesiaApiKey')
    expect(safe).not.toHaveProperty('deepgramApiKey')
    expect(JSON.stringify(safe)).not.toContain('sk_car_secret')
    expect(JSON.stringify(safe)).not.toContain('dg_secret')
  })

  it('S55-5: provider credential形のUserSettings fieldはopenaiApiKeyだけ(新規は隔離storeへ)', () => {
    // CORE-0: 新しいprovider keyをUserSettingsへ足した瞬間にここが落ちる。
    // settings.jsonではなくcredentialStore(userData/*.bin)へ配線すること
    expect(USER_SETTINGS_KEYS.filter(isCredentialShapedSettingsKey)).toEqual(['openaiApiKey'])
  })
})
