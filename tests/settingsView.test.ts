import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { toSafeSettings } from '../src/main/settings'

describe('S2-9: SafeSettings(APIキーはmainプロセスのみ)', () => {
  it('APIキーの実値を含まず、設定済みフラグだけを返す', () => {
    const safe = toSafeSettings({
      ...DEFAULT_SETTINGS,
      openaiApiKey: 'sk-secret',
      deepgramApiKey: ''
    })

    expect(safe).not.toHaveProperty('openaiApiKey')
    expect(safe).not.toHaveProperty('deepgramApiKey')
    expect(safe.hasOpenaiKey).toBe(true)
    expect(safe.hasDeepgramKey).toBe(false)
    expect(JSON.stringify(safe)).not.toContain('sk-secret')
  })

  it('空白のみのキーは未設定として扱う', () => {
    const safe = toSafeSettings({ ...DEFAULT_SETTINGS, openaiApiKey: '   ' })
    expect(safe.hasOpenaiKey).toBe(false)
  })

  it('キー以外の設定値はそのまま引き継ぐ', () => {
    const safe = toSafeSettings({ ...DEFAULT_SETTINGS, myLang: 'en', liveHoldSec: 3 })
    expect(safe.myLang).toBe('en')
    expect(safe.liveHoldSec).toBe(3)
    expect(safe.meetingBrief).toEqual(DEFAULT_SETTINGS.meetingBrief)
  })
})
