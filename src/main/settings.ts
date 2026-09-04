import { app, safeStorage } from 'electron'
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
import { setStoredOpenAiApiKey } from './credentials'
import { LAYOUT_LIMITS } from '@shared/cockpitLayout'
import { normalizeTranscriptDisplay } from '@shared/transcriptView'

/**
 * GUI設定はuserData/settings.json、provider keyはElectron safeStorageで暗号化した別blobに永続化する。
 * 入力はGUIで完結させる(.envは開発時のフォールバック)。
 * provider keyの取得はcredentials.tsだけが所有し、設定保存からenvへは書き戻さない。
 */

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

function credentialPath(): string {
  return join(app.getPath('userData'), 'openai-api-key.bin')
}

function writeAtomic(path: string, bytes: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    if (typeof bytes === 'string') writeSync(fd, bytes)
    else writeSync(fd, Buffer.from(bytes))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, path)
}

function persistOpenAiApiKey(value: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    if (value.length === 0 && !existsSync(credentialPath())) return
    throw new Error('openai_api_key_safe_storage_unavailable')
  }
  writeAtomic(credentialPath(), safeStorage.encryptString(value))
}

/** null=暗号化store未作成。空文字は明示的に削除済み。 */
function loadEncryptedOpenAiApiKey(): string | null {
  const path = credentialPath()
  if (!existsSync(path)) return null
  if (!safeStorage.isEncryptionAvailable()) {
    console.error('[settings] OpenAI APIキーを復号できません: safeStorage unavailable')
    return ''
  }
  try {
    return safeStorage.decryptString(readFileSync(path)).trim()
  } catch (error) {
    console.error('[settings] OpenAI APIキーの暗号化storeが壊れています:', error)
    return ''
  }
}

function withoutOpenAiApiKey<T extends object>(value: T): Omit<T, 'openaiApiKey'> {
  const current = { ...value } as Record<string, unknown>
  delete current.openaiApiKey
  return current as Omit<T, 'openaiApiKey'>
}

export interface LoadSettingsOptions {
  /** Commercial relay never consumes the Personal/BYOK credential. */
  deferOpenAiCredential?: boolean
}

export function loadSettings(options: LoadSettingsOptions = {}): UserSettings {
  const deferredCredential = options.deferOpenAiCredential === true
  const path = settingsPath()
  if (!existsSync(path)) {
    const openaiApiKey = deferredCredential
      ? ''
      : loadEncryptedOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
    setStoredOpenAiApiKey(openaiApiKey)
    const e2eUiLanguage = process.env.JIDO_E2E_UI_LANGUAGE
    const explicitE2eUiLanguage = process.env.JIDO_E2E === '1' &&
      (e2eUiLanguage === 'system' || e2eUiLanguage === 'ja' || e2eUiLanguage === 'en')
      ? e2eUiLanguage
      : undefined
    return {
      ...DEFAULT_SETTINGS,
      // Tests must choose an explicit fixture language when they need one.
      // Without it, a fresh profile follows the same OS-locale path as production.
      ...(explicitE2eUiLanguage ? { uiLanguage: explicitE2eUiLanguage } : {}),
      openaiApiKey
    }
  }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    const openaiApiKey = deferredCredential
      ? ''
      : loadEncryptedOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
    setStoredOpenAiApiKey(openaiApiKey)
    return { ...DEFAULT_SETTINGS, openaiApiKey }
  }
  try {
    const raw = JSON.parse(text) as Partial<UserSettings> & LegacyLanguageFields & {
      fnHotkey?: boolean // 旧形式(booleanのFnトグル)からの移行
    }
    const legacyOpenAiApiKey = typeof raw.openaiApiKey === 'string' ? raw.openaiApiKey.trim() : ''
    const migrated: Partial<UserSettings> = withoutOpenAiApiKey(withoutLegacyLanguageFields(raw))
    if (raw.pttKey === undefined && raw.fnHotkey !== undefined) {
      migrated.pttKey = raw.fnHotkey ? 'fn' : 'none'
    }
    let openaiApiKey = deferredCredential ? '' : loadEncryptedOpenAiApiKey()
    if (!deferredCredential && openaiApiKey === null && legacyOpenAiApiKey) {
      // 旧settings.jsonの平文キーは、暗号化blobのdurable化後にだけ原本から除く。
      if (safeStorage.isEncryptionAvailable()) {
        persistOpenAiApiKey(legacyOpenAiApiKey)
        const scrubbed = withoutOpenAiApiKey(raw)
        writeAtomic(path, JSON.stringify(scrubbed, null, 2))
        openaiApiKey = legacyOpenAiApiKey
      } else {
        console.error('[settings] legacy OpenAI APIキーをsafeStorageへ移行できないため使用しません')
        openaiApiKey = ''
      }
    }
    const settings = {
      ...DEFAULT_SETTINGS,
      ...migrated,
      transcriptDisplay: normalizeTranscriptDisplay(migrated.transcriptDisplay),
      openaiApiKey: openaiApiKey ?? ''
    }
    setStoredOpenAiApiKey(settings.openaiApiKey)
    return settings
  } catch (err) {
    // S42-2: 壊れた設定(APIキー入り)を既定値で黙って上書きすると、次のsaveSettingsで
    // キーが恒久消去される。原本をrenameで退避してから既定値で継続する
    try {
      renameSync(path, `${path}.corrupt-${Date.now()}`)
    } catch {
      // 退避に失敗しても起動は続ける(読み取り専用FS等)
    }
    console.error('[settings] settings.jsonが壊れています。退避して既定値で継続します:', err)
    const openaiApiKey = deferredCredential
      ? ''
      : loadEncryptedOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
    setStoredOpenAiApiKey(openaiApiKey)
    return { ...DEFAULT_SETTINGS, openaiApiKey }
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
  // S42-2: provider keyはsafeStorage暗号化blobへ分離。一般設定もtmp+fsync+renameで書く。
  const path = settingsPath()
  persistOpenAiApiKey(s.openaiApiKey.trim())
  const persisted = withoutOpenAiApiKey(withoutLegacyLanguageFields(s))
  writeAtomic(path, JSON.stringify(persisted, null, 2))
  setStoredOpenAiApiKey(s.openaiApiKey)
}

/** GUIの差分保存を完全な設定へ畳み込む。資格情報と利用モードは別の意思決定。 */
export function mergeSettingsPatch(previous: UserSettings, patch: SettingsPatch): UserSettings {
  const nonLanguagePatch = withoutLegacyLanguageFields(patch)
  return { ...previous, ...nonLanguagePatch }
}

const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

/** Runtime IPC decoder. Unknown keys and over-budget nested values have effect count zero. */
export function parseSettingsPatch(value: unknown): SettingsPatch | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype) return null
  const input = value as Record<string, unknown>
  const allowed = new Set(['openaiApiKey', 'processingMode', 'pttKey', 'minutesFolder', 'meetingBrief',
    'screenShareProtection', 'confirmBeforeBoost', 'uiLanguage', 'transcriptDisplay', 'uiLayout'])
  if (Object.keys(input).some((key) => !allowed.has(key))) return null
  if ('openaiApiKey' in input && !boundedString(input.openaiApiKey, 16_384)) return null
  if ('processingMode' in input && input.processingMode !== 'cloud' && input.processingMode !== 'local') return null
  if ('pttKey' in input && !['fn', 'rcmd', 'ropt', 'rctrl', 'none'].includes(String(input.pttKey))) return null
  if ('minutesFolder' in input && !boundedString(input.minutesFolder, 4_096)) return null
  if ('screenShareProtection' in input && typeof input.screenShareProtection !== 'boolean') return null
  if ('confirmBeforeBoost' in input && typeof input.confirmBeforeBoost !== 'boolean') return null
  if ('uiLanguage' in input && input.uiLanguage !== 'system' && input.uiLanguage !== 'ja' && input.uiLanguage !== 'en') return null
  if ('transcriptDisplay' in input) {
    const display = input.transcriptDisplay
    if (typeof display !== 'object' || display === null || Array.isArray(display)) return null
    const record = display as Record<string, unknown>
    if (Object.keys(record).sort().join(',') !== 'format,speakers' ||
      (record.format !== 'translated_with_original' && record.format !== 'original') ||
      (record.speakers !== 'both' && record.speakers !== 'remote' && record.speakers !== 'me')) return null
  }
  if ('meetingBrief' in input) {
    const brief = input.meetingBrief
    if (typeof brief !== 'object' || brief === null || Array.isArray(brief)) return null
    const record = brief as Record<string, unknown>
    if (Object.keys(record).some((key) => !['agenda', 'participants', 'myRole', 'glossary'].includes(key)) ||
      !boundedString(record.agenda, 20_000) || !boundedString(record.participants, 20_000) ||
      !boundedString(record.myRole, 20_000) || !Array.isArray(record.glossary) || record.glossary.length > 256 ||
      record.glossary.some((item) => typeof item !== 'object' || item === null || Array.isArray(item) ||
        Object.keys(item as object).some((key) => key !== 'term' && key !== 'translation') ||
        !boundedString((item as Record<string, unknown>).term, 2_000) ||
        !boundedString((item as Record<string, unknown>).translation, 2_000))) return null
  }
  if ('uiLayout' in input) {
    const layout = input.uiLayout
    if (typeof layout !== 'object' || layout === null || Array.isArray(layout)) return null
    const record = layout as Record<string, unknown>
    if (Object.keys(record).sort().join(',') !== 'rightVisible,rightWidth,sidebarVisible,sidebarWidth' ||
      typeof record.sidebarVisible !== 'boolean' || typeof record.rightVisible !== 'boolean' ||
      typeof record.sidebarWidth !== 'number' || !Number.isFinite(record.sidebarWidth) ||
      record.sidebarWidth < LAYOUT_LIMITS.sidebar.min || record.sidebarWidth > LAYOUT_LIMITS.sidebar.max ||
      typeof record.rightWidth !== 'number' || !Number.isFinite(record.rightWidth) ||
      record.rightWidth < LAYOUT_LIMITS.right.min || record.rightWidth > LAYOUT_LIMITS.right.max) return null
  }
  return input as SettingsPatch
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
