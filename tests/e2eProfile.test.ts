import { describe, expect, it } from 'vitest'
import { checkName, resolveE2eProfile } from '../scripts/e2e/profile'

describe('S20-9 E2E localプロファイル', () => {
  it('localは翻訳を必須化し、local処理モードをdev-appへ渡す', () => {
    const profile = resolveE2eProfile('local')

    expect(profile).toEqual({
      kind: 'local',
      translationRequired: true,
      devEnv: { JIDO_PROCESSING_MODE: 'local' }
    })
    expect(checkName(profile, 'V1 translation')).toBe('[local] V1 translation')
  })

  it.each([undefined, '', 'cloud', 'unknown'])(
    '未指定・非local(%s)は既存cloud設定とチェック名を変えない',
    (value) => {
      const profile = resolveE2eProfile(value)

      // S30-6: cloudも処理モードを明示固定する(保存設定がlocalでも同時通訳V8が成立するように)
      expect(profile).toEqual({
        kind: 'cloud',
        translationRequired: false,
        devEnv: { JIDO_PROCESSING_MODE: 'cloud' }
      })
      expect(checkName(profile, 'V1 translation')).toBe('V1 translation')
    }
  )
})
