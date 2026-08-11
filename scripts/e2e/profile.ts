export type E2eProfileKind = 'cloud' | 'local'

export interface E2eProfilePlan {
  kind: E2eProfileKind
  translationRequired: boolean
  devEnv: NodeJS.ProcessEnv
}

/**
 * S20-9/S20-10: 未指定時のcloud経路を保ったままlocal専用差分を解決する。
 * offline(S20-10)はseatbelt(sandbox-exec)内でChromium自身のサンドボックス初期化が
 * EPERMになるため、検証専用にELECTRON_DISABLE_SANDBOXを付ける(製品動作には影響しない)。
 */
export function resolveE2eProfile(
  value: string | undefined,
  offline: boolean = process.env.JIDO_E2E_OFFLINE === '1'
): E2eProfilePlan {
  if (value === 'local') {
    return {
      kind: 'local',
      translationRequired: true,
      devEnv: {
        JIDO_PROCESSING_MODE: 'local',
        ...(offline ? { ELECTRON_DISABLE_SANDBOX: '1' } : {})
      }
    }
  }
  // S30-6: cloudプロファイルもモードを明示固定する。保存設定がlocalのままだと
  // 同時通訳(V8)がS30-6のガードで拒否され、cloud経路の検証が成立しない
  return { kind: 'cloud', translationRequired: false, devEnv: { JIDO_PROCESSING_MODE: 'cloud' } }
}

/** local結果だけをcloud結果と見分けられる名前にする。 */
export function checkName(profile: E2eProfilePlan, name: string): string {
  return profile.kind === 'local' ? `[local] ${name}` : name
}
