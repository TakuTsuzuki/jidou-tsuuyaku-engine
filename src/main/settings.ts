import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type SafeSettings, type UserSettings } from '@shared/types'

/**
 * GUI設定の永続化(userData/settings.json)。
 * APIキー等の設定はすべてGUIで完結させる(.envは開発時のフォールバック)。
 * 保存時に process.env へ反映するため、既存のプロバイダ実装は無変更で動く。
 */

const ENV_MAP: Array<[keyof UserSettings, string]> = [
  ['openaiApiKey', 'OPENAI_API_KEY'],
  ['cartesiaApiKey', 'CARTESIA_API_KEY'] // S16-6: SimulエンジンのストリーミングTTS
]

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): UserSettings {
  try {
    if (existsSync(settingsPath())) {
      const raw = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<UserSettings> & {
        fnHotkey?: boolean // 旧形式(booleanのFnトグル)からの移行
      }
      const migrated: Partial<UserSettings> = { ...raw }
      if (raw.pttKey === undefined && raw.fnHotkey !== undefined) {
        migrated.pttKey = raw.fnHotkey ? 'fn' : 'none'
      }
      return { ...DEFAULT_SETTINGS, ...migrated }
    }
  } catch {
    // 壊れていたら既定値から
  }
  return { ...DEFAULT_SETTINGS }
}

export function saveSettings(s: UserSettings): void {
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2), { mode: 0o600 })
  applyToEnv(s)
}

/** 設定をprocess.envへ反映(GUI設定 > .env の優先順)。空キーは.envフォールバックを保持する */
export function applyToEnv(s: UserSettings): void {
  for (const [key, env] of ENV_MAP) {
    const v = s[key]
    if (typeof v === 'string' && v.trim()) process.env[env] = v.trim()
  }
}

/**
 * rendererへ返す設定ビュー(不変条件「APIキーはmainプロセスのみ」)。
 * キーの実値は落とし、設定済みかどうかのフラグだけを渡す
 */
export function toSafeSettings(s: UserSettings): SafeSettings {
  const { openaiApiKey, cartesiaApiKey, ...rest } = s
  return {
    ...rest,
    hasOpenaiKey: openaiApiKey.trim().length > 0,
    hasCartesiaKey: cartesiaApiKey.trim().length > 0
  }
}
