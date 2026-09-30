import { isUiLanguagePreference } from '@shared/uiLanguage'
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
  USER_SETTINGS_KEYS,
  type SafeSettings,
  type SettingsPatch,
  type UserSettings
} from '@shared/types'
import { getStoredOpenAiApiKey, setStoredOpenAiApiKey } from './credentials'
import { LAYOUT_LIMITS } from '@shared/cockpitLayout'
import { normalizeTranscriptDisplay } from '@shared/transcriptView'

/**
 * GUI設定はuserData/settings.json、provider keyは隔離workerがKeychain暗号化した別blobに永続化する。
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

function withoutOpenAiApiKey<T extends object>(value: T): Omit<T, 'openaiApiKey'> {
  const current = { ...value } as Record<string, unknown>
  delete current.openaiApiKey
  return current as Omit<T, 'openaiApiKey'>
}

const KNOWN_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>(USER_SETTINGS_KEYS)

/**
 * provider credentialの形をしたキー名。UserSettingsの外側でこれに当たるfieldは、
 * 現行コードに読み手が無くても平文のまま持ち回らない(S55-5)。
 */
const CREDENTIAL_SHAPED_KEY = /(api[-_]?key|access[-_]?token|token|secret|credential|password)/i

export function isCredentialShapedSettingsKey(key: string): boolean {
  return CREDENTIAL_SHAPED_KEY.test(key)
}

/**
 * S55-5: 永続化とrendererビューの唯一の射影。UserSettingsに無いキーはここで落ちる。
 * 旧buildのprovider平文キー(cartesiaApiKey等)や旧言語fieldはこの境界を越えない。
 */
function pickKnownSettings<T extends object>(value: T): Partial<UserSettings> {
  const picked: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (KNOWN_SETTINGS_KEYS.has(key)) picked[key] = entry
  }
  return picked as Partial<UserSettings>
}

/**
 * S55-5: UserSettingsに存在しないcredential形のfieldを、読み込み時にsettings.jsonから外す。
 * 現行コードはこれらを一切読まない(CartesiaはS16-6でenv専用へ戻した)ため移行先は無く、
 * 残しても「rendererへ漏れる経路」と「平文のままの保管」だけが増える。
 * openaiApiKeyは既知キーなので対象外で、移行後の除去はscrubLegacyOpenAiApiKeyが所有する。
 */
function scrubUnknownCredentialFields(path: string, raw: Record<string, unknown>): void {
  const dead = Object.keys(raw).filter(
    (key) => !KNOWN_SETTINGS_KEYS.has(key) && isCredentialShapedSettingsKey(key)
  )
  if (dead.length === 0) return
  const scrubbed = { ...raw }
  for (const key of dead) delete scrubbed[key]
  try {
    writeAtomic(path, JSON.stringify(scrubbed, null, 2))
  } catch {
    // 読み取り専用FS等では除去できない。値はどのみちメモリへ載せない
    return
  }
  console.warn(
    `[settings] 現行コードが読まない旧provider credentialをsettings.jsonから削除しました: ${dead.join(', ')}。` +
      '値が生きている場合は発行元で失効(rotate)してください'
  )
}

export interface LoadSettingsOptions {
  /** Compatibility marker. S55 v2では全readが常にcredential-deferred。 */
  deferOpenAiCredential?: boolean
}

export function loadSettings(options: LoadSettingsOptions = {}): UserSettings {
  void options
  const path = settingsPath()
  if (!existsSync(path)) {
    const openaiApiKey = getStoredOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
    const e2eUiLanguage = process.env.JIDO_E2E_UI_LANGUAGE
    const explicitE2eUiLanguage = process.env.JIDO_E2E === '1' &&
      isUiLanguagePreference(e2eUiLanguage)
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
    const openaiApiKey = getStoredOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
    return { ...DEFAULT_SETTINGS, openaiApiKey }
  }
  try {
    const raw = JSON.parse(text) as Partial<UserSettings> & LegacyLanguageFields & {
      fnHotkey?: boolean // 旧形式(booleanのFnトグル)からの移行
    }
    scrubUnknownCredentialFields(path, raw as Record<string, unknown>)
    const migrated: Partial<UserSettings> = withoutOpenAiApiKey(pickKnownSettings(raw))
    if (raw.pttKey === undefined && raw.fnHotkey !== undefined) {
      migrated.pttKey = raw.fnHotkey ? 'fn' : 'none'
    }
    const openaiApiKey = getStoredOpenAiApiKey() ?? ''
    const settings = {
      ...DEFAULT_SETTINGS,
      ...migrated,
      showMeetingIndicator: typeof migrated.showMeetingIndicator === 'boolean'
        ? migrated.showMeetingIndicator : DEFAULT_SETTINGS.showMeetingIndicator,
      meetingCallPrompt: typeof migrated.meetingCallPrompt === 'boolean' ? migrated.meetingCallPrompt : DEFAULT_SETTINGS.meetingCallPrompt,
      transcriptDisplay: normalizeTranscriptDisplay(migrated.transcriptDisplay),
      // S78-1: 壊れた値は「未設定」に戻す(黙って全カレンダーを読む方へは倒さない)
      myCalendarIds: migrated.myCalendarIds === null || validCalendarIds(migrated.myCalendarIds) ? migrated.myCalendarIds ?? null : null,
      // S73-6(v3): 旧既定(OFF)がそのまま保存されていただけの設定は、利用者が選ぶまで新しい既定(ON)に従う
      ...(migrated.calendarSyncDecided === true ? {} : { calendarSync: DEFAULT_SETTINGS.calendarSync, calendarSyncDecided: false }),
      openaiApiKey: openaiApiKey ?? ''
    }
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
    const openaiApiKey = getStoredOpenAiApiKey() ?? DEFAULT_SETTINGS.openaiApiKey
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

/**
 * Personal credential workerが暗号化blobを確立した後だけ呼ぶ。workerは一般設定を
 * 書き戻さず、mainの最新snapshotから旧平文fieldだけを除去する。
 */
export function scrubLegacyOpenAiApiKey(): void {
  const path = settingsPath()
  try {
    if (!existsSync(path)) return
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    if (!Object.hasOwn(raw, 'openaiApiKey')) return
    const scrubbed = withoutOpenAiApiKey(raw)
    writeAtomic(path, JSON.stringify(scrubbed, null, 2))
  } catch {
    // 壊れた一般設定の退避/回復はloadSettingsの既存ownerに任せる。
  }
}

function currentLegacyOpenAiApiKey(path: string): string | null {
  try {
    if (!existsSync(path)) return null
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    const value = typeof raw.openaiApiKey === 'string' ? raw.openaiApiKey.trim() : ''
    return value && value.length <= 16_384 ? value : null
  } catch {
    return null
  }
}

export interface SaveSettingsOptions {
  /**
   * falseなら一般設定だけを保存し、未完了のhydrationを空値で上書きしない。
   * 暗号blobの永続化は値にかかわらずPersonal credential workerだけが所有する。
   */
  updateOpenAiCredentialCache?: boolean
}

export function saveSettings(s: UserSettings, options: SaveSettingsOptions = {}): void {
  // S42-2/S55: provider keyは隔離workerの暗号化blob、一般設定はmainのJSONが所有する。
  const path = settingsPath()
  const updateCredentialCache = options.updateOpenAiCredentialCache !== false
  const nonSecretSettings = withoutOpenAiApiKey(pickKnownSettings(s))
  // Until the worker durably publishes the encrypted blob, a legacy plaintext field
  // may still be the sole credential copy. An unrelated autosave must carry it forward.
  const legacyOpenAiApiKey = updateCredentialCache ? null : currentLegacyOpenAiApiKey(path)
  const persisted = legacyOpenAiApiKey
    ? { ...nonSecretSettings, openaiApiKey: legacyOpenAiApiKey }
    : nonSecretSettings
  writeAtomic(path, JSON.stringify(persisted, null, 2))
  if (updateCredentialCache) setStoredOpenAiApiKey(s.openaiApiKey)
}

/** GUIの差分保存を完全な設定へ畳み込む。資格情報と利用モードは別の意思決定。 */
export function mergeSettingsPatch(previous: UserSettings, patch: SettingsPatch): UserSettings {
  const nonLanguagePatch = withoutLegacyLanguageFields(patch)
  return { ...previous, ...nonLanguagePatch }
}

const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

/** S78-1: EventKit calendarIdentifier の集合(空文字・重複・過大は受けない) */
const validCalendarIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 256 && new Set(value).size === value.length &&
  value.every((id) => boundedString(id, 4_096) && id.trim().length > 0)

/** Runtime IPC decoder. Unknown keys and over-budget nested values have effect count zero. */
export function parseSettingsPatch(value: unknown): SettingsPatch | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype) return null
  const input = value as Record<string, unknown>
  const allowed = new Set(['openaiApiKey', 'processingMode', 'pttKey', 'hotkeySetup', 'minutesFolder', 'meetingBrief',
    'screenShareProtection', 'calendarSync', 'calendarSyncDecided', 'calendarTargetId', 'appCalendarId', 'myCalendarIds', 'showMeetingIndicator', 'meetingCallPrompt', 'confirmBeforeBoost', 'uiLanguage', 'transcriptDisplay',
    'uiLayout'])
  if (Object.keys(input).some((key) => !allowed.has(key))) return null
  if ('openaiApiKey' in input && !boundedString(input.openaiApiKey, 16_384)) return null
  if ('processingMode' in input && input.processingMode !== 'cloud' && input.processingMode !== 'local') return null
  if ('hotkeySetup' in input && !['accepted', 'declined', 'restored'].includes(String(input.hotkeySetup))) return null
  if ('pttKey' in input && !['fn', 'rcmd', 'ropt', 'rctrl', 'none'].includes(String(input.pttKey))) return null
  if ('minutesFolder' in input && !boundedString(input.minutesFolder, 4_096)) return null
  if ('screenShareProtection' in input && typeof input.screenShareProtection !== 'boolean') return null
  if ('calendarSync' in input && typeof input.calendarSync !== 'boolean') return null
  if ('calendarSyncDecided' in input && typeof input.calendarSyncDecided !== 'boolean') return null
  if ('calendarTargetId' in input && input.calendarTargetId !== null && !boundedString(input.calendarTargetId, 4_096)) return null
  if ('appCalendarId' in input && input.appCalendarId !== null && !boundedString(input.appCalendarId, 4_096)) return null
  if ('myCalendarIds' in input && input.myCalendarIds !== null && !validCalendarIds(input.myCalendarIds)) return null
  if ('showMeetingIndicator' in input && typeof input.showMeetingIndicator !== 'boolean') return null
  if ('meetingCallPrompt' in input && typeof input.meetingCallPrompt !== 'boolean') return null
  if ('confirmBeforeBoost' in input && typeof input.confirmBeforeBoost !== 'boolean') return null
  if ('uiLanguage' in input && !isUiLanguagePreference(input.uiLanguage)) return null
  if ('transcriptDisplay' in input) {
    const display = input.transcriptDisplay
    if (typeof display !== 'object' || display === null || Array.isArray(display)) return null
    const record = display as Record<string, unknown>
    if (Object.keys(record).sort().join(',') !== 'format,grouping,speakers' ||
      (record.format !== 'translated_with_original' && record.format !== 'original') ||
      (record.speakers !== 'both' && record.speakers !== 'remote' && record.speakers !== 'me') ||
      (record.grouping !== 'utterance' && record.grouping !== 'turn')) return null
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
  // S73-6(v3): 連携の ON/OFF を patch で変えたら、それは利用者の選択(以後は既定に戻さない)
  return ('calendarSync' in input ? { ...input, calendarSyncDecided: true } : input) as SettingsPatch
}

/**
 * rendererへ返す設定ビュー(不変条件「APIキーはmainプロセスのみ」)。
 * キーの実値は落とし、設定済みかどうかのフラグだけを渡す
 */
export function toSafeSettings(s: UserSettings): SafeSettings {
  const { openaiApiKey, ...rest } = pickKnownSettings(s) as UserSettings
  return {
    ...rest,
    hasOpenaiKey: typeof openaiApiKey === 'string' && openaiApiKey.trim().length > 0
  }
}
