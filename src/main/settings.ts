import { app } from 'electron'
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync
} from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  type SafeSettings,
  type SettingsPatch,
  type UserSettings
} from '@shared/types'

/**
 * GUI設定の永続化(userData/settings.json)。
 * APIキー等の設定はすべてGUIで完結させる(.envは開発時のフォールバック)。
 * 保存時に process.env へ反映するため、既存のプロバイダ実装は無変更で動く。
 */

const ENV_MAP: Array<[keyof UserSettings, string]> = [
  ['openaiApiKey', 'OPENAI_API_KEY'],
]

type LegacyLanguageFields = {
  readonly myLang?: unknown
  readonly meetingLang?: unknown
}

/**
 * Language Settings V2 migration boundary. Legacy keys are accepted only as
 * raw migration input; current settings persistence and renderer views must
 * never carry them forward.
 */
function withoutLegacyLanguageFields<T extends object>(value: T): Omit<T, keyof LegacyLanguageFields> {
  const current = { ...value } as Record<string, unknown>
  delete current.myLang
  delete current.meetingLang
  return current as Omit<T, keyof LegacyLanguageFields>
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): UserSettings {
  const path = settingsPath()
  if (!existsSync(path)) return { ...DEFAULT_SETTINGS }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
  try {
    const raw = JSON.parse(text) as Partial<UserSettings> & LegacyLanguageFields & {
      fnHotkey?: boolean // 旧形式(booleanのFnトグル)からの移行
    }
    const migrated: Partial<UserSettings> = withoutLegacyLanguageFields(raw)
    if (raw.pttKey === undefined && raw.fnHotkey !== undefined) {
      migrated.pttKey = raw.fnHotkey ? 'fn' : 'none'
    }
    return { ...DEFAULT_SETTINGS, ...migrated }
  } catch (err) {
    // S42-2: 壊れた設定(APIキー入り)を既定値で黙って上書きすると、次のsaveSettingsで
    // キーが恒久消去される。原本をrenameで退避してから既定値で継続する
    try {
      renameSync(path, `${path}.corrupt-${Date.now()}`)
    } catch {
      // 退避に失敗しても起動は続ける(読み取り専用FS等)
    }
    console.error('[settings] settings.jsonが壊れています。退避して既定値で継続します:', err)
    return { ...DEFAULT_SETTINGS }
  }
}

/**
 * T104 upgrade input. Missing settings.json is a fresh install; DEFAULT_SETTINGS
 * must never be mistaken for a persisted legacy `auto` choice.
 */
export function loadLegacyLanguageSettings(): Record<string, unknown> {
  try {
    if (!existsSync(settingsPath())) return {}
    const raw = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Record<string, unknown>
    const legacy: Record<string, unknown> = {}
    if (Object.hasOwn(raw, 'myLang')) legacy.myLang = raw.myLang
    if (Object.hasOwn(raw, 'meetingLang')) legacy.meetingLang = raw.meetingLang
    return legacy
  } catch {
    return {}
  }
}

export function saveSettings(s: UserSettings): void {
  // S42-2: APIキーを持つファイルなので、書込中クラッシュで壊れないtmp+fsync+renameで書く
  // (LanguagePreferencesStore.saveLockedと同型)
  const path = settingsPath()
  const tmp = `${path}.tmp-${process.pid}`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, JSON.stringify(withoutLegacyLanguageFields(s), null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
  applyToEnv(s)
}

/**
 * GUIの差分保存を完全な設定へ畳み込む。
 * 新しいOpenAI APIキーを保存する操作は、同じ操作でlocalを明示していない限り
 * クラウドを使う意思表示として扱う。従来はキーだけ保存して処理モードがlocalに
 * 残ったため、見た目と実providerが食い違い、次の開始操作が成立しなかった。
 */
export function mergeSettingsPatch(previous: UserSettings, patch: SettingsPatch): UserSettings {
  const nonLanguagePatch = withoutLegacyLanguageFields(patch)
  const next = { ...previous, ...nonLanguagePatch }
  if (
    patch.openaiApiKey !== undefined &&
    patch.openaiApiKey.trim().length > 0 &&
    patch.processingMode === undefined
  ) {
    next.processingMode = 'cloud'
  }
  return next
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
  const { openaiApiKey, ...rest } = withoutLegacyLanguageFields(s)
  return {
    ...rest,
    hasOpenaiKey: openaiApiKey.trim().length > 0
  }
}
