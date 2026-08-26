import { open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  parseLanguagePreferencesV2,
  type LanguagePreferencesV2
} from '../../shared/languagePreferences'

const V2_FILE_NAME = 'language-preferences-v2.json'
const PROFILE_V1_FILE_NAME = 'language-settings.json'
const LEGACY_SETTINGS_FILE_NAME = 'settings.json'

export type LanguagePreferencesLoadResult =
  | { readonly kind: 'ready'; readonly preferences: LanguagePreferencesV2 }
  | {
      readonly kind: 'migration_candidate'
      readonly languageSettings: unknown
      readonly legacySettings: unknown
      readonly v1MtimeAtMigration: number | null
    }
  | { readonly kind: 'fresh_candidate' }
  | { readonly kind: 'read_error'; readonly reason: 'parse_error' | 'io_error' }
  | { readonly kind: 'future_version'; readonly foundVersion: number }

export type LanguagePreferencesSaveResult =
  | { readonly ok: true; readonly preferences: LanguagePreferencesV2 }
  | {
      readonly ok: false
      readonly reason: 'stale_revision' | 'future_version' | 'write_failed' | 'invalid_preferences'
      readonly currentRevision: number | null
    }

export interface LanguagePreferencesStoreOptions {
  readonly now?: () => number
}

type JsonReadResult =
  | { readonly kind: 'absent' }
  | { readonly kind: 'value'; readonly value: unknown }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'io_error' }

type CurrentV2 =
  | { readonly kind: 'absent' }
  | { readonly kind: 'ready'; readonly preferences: LanguagePreferencesV2 }
  | { readonly kind: 'corrupt'; readonly raw: Buffer }
  | { readonly kind: 'future_version'; readonly foundVersion: number }
  | { readonly kind: 'io_error' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function hasProfilePair(value: unknown): boolean {
  if (!isRecord(value)) return false
  const profile = isRecord(value.languageProfile) ? value.languageProfile : value
  return typeof profile.primaryLanguage === 'string'
}

function hasLegacyPair(value: unknown): boolean {
  return isRecord(value) && typeof value.myLang === 'string'
}

function sortedJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJsonValue)
  if (!value || typeof value !== 'object') return value
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) {
    result[key] = sortedJsonValue(source[key])
  }
  return result
}

function canonicalPreferencesBytes(preferences: LanguagePreferencesV2): Buffer {
  return Buffer.from(`${JSON.stringify(sortedJsonValue(preferences))}\n`, 'utf8')
}

async function readJson(path: string): Promise<JsonReadResult> {
  let raw: Buffer
  try {
    raw = await readFile(path)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'io_error' }
  }
  try {
    return { kind: 'value', value: JSON.parse(raw.toString('utf8')) }
  } catch {
    return { kind: 'malformed' }
  }
}

async function readCurrentV2(path: string): Promise<CurrentV2> {
  let raw: Buffer
  try {
    raw = await readFile(path)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'io_error' }
  }
  let value: unknown
  try {
    value = JSON.parse(raw.toString('utf8'))
  } catch {
    return { kind: 'corrupt', raw }
  }
  const parsed = parseLanguagePreferencesV2(value)
  if (parsed.ok) return { kind: 'ready', preferences: parsed.preferences }
  if (parsed.reason === 'future_version') {
    return {
      kind: 'future_version',
      foundVersion: isRecord(value) && typeof value.schemaVersion === 'number' ? value.schemaVersion : 3
    }
  }
  return { kind: 'corrupt', raw }
}

/** Read-only consumer entry point for features that need the durable V2 snapshot. */
export async function loadPersistedLanguagePreferencesV2(
  userDataDirectory: string
): Promise<LanguagePreferencesV2 | null> {
  const current = await readCurrentV2(join(userDataDirectory, V2_FILE_NAME))
  return current.kind === 'ready' ? current.preferences : null
}

export class LanguagePreferencesStore {
  private readonly v2Path: string
  private readonly profileV1Path: string
  private readonly legacySettingsPath: string
  private readonly now: () => number
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly userDataDirectory: string,
    options: LanguagePreferencesStoreOptions = {}
  ) {
    this.v2Path = join(userDataDirectory, V2_FILE_NAME)
    this.profileV1Path = join(userDataDirectory, PROFILE_V1_FILE_NAME)
    this.legacySettingsPath = join(userDataDirectory, LEGACY_SETTINGS_FILE_NAME)
    this.now = options.now ?? Date.now
  }

  async load(): Promise<LanguagePreferencesLoadResult> {
    const current = await this.readCurrentV2()
    if (current.kind === 'ready') return current
    if (current.kind === 'future_version') return current
    if (current.kind === 'corrupt') return { kind: 'read_error', reason: 'parse_error' }
    if (current.kind === 'io_error') return { kind: 'read_error', reason: 'io_error' }

    const [languageSettings, legacySettings] = await Promise.all([
      readJson(this.profileV1Path),
      readJson(this.legacySettingsPath)
    ])
    if (languageSettings.kind === 'io_error' || legacySettings.kind === 'io_error') {
      return { kind: 'read_error', reason: 'io_error' }
    }
    const languageSettingsValue = languageSettings.kind === 'value' ? languageSettings.value : null
    const legacySettingsValue = legacySettings.kind === 'value' ? legacySettings.value : null
    const selectedPath = hasProfilePair(languageSettingsValue)
      ? this.profileV1Path
      : hasLegacyPair(legacySettingsValue)
        ? this.legacySettingsPath
        : null
    if (selectedPath === null) return { kind: 'fresh_candidate' }

    try {
      return {
        kind: 'migration_candidate',
        languageSettings: languageSettingsValue,
        legacySettings: legacySettingsValue,
        v1MtimeAtMigration: (await stat(selectedPath)).mtimeMs
      }
    } catch {
      return { kind: 'read_error', reason: 'io_error' }
    }
  }

  async latestV1Mtime(): Promise<number | null> {
    const candidates = [
      { path: this.profileV1Path, hasPair: hasProfilePair }
    ] as const
    const values = await Promise.all(candidates.map(async ({ path, hasPair }) => {
      const value = await readJson(path)
      if (value.kind === 'io_error') throw new Error('v1_mtime_read_failed')
      if (value.kind !== 'value' || !hasPair(value.value)) return null
      try {
        return (await stat(path)).mtimeMs
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    }))
    const existing = values.filter((value): value is number => value !== null)
    return existing.length === 0 ? null : Math.max(...existing)
  }

  save(
    next: LanguagePreferencesV2,
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<LanguagePreferencesSaveResult> {
    const operation = this.queue.then(() => this.saveLocked(next, expectedRevision, signal))
    this.queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async readCurrentV2(): Promise<CurrentV2> {
    return readCurrentV2(this.v2Path)
  }

  private async saveLocked(
    next: LanguagePreferencesV2,
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<LanguagePreferencesSaveResult> {
    if (signal?.aborted) return { ok: false, reason: 'write_failed', currentRevision: null }
    const validation = parseLanguagePreferencesV2(next)
    if (!validation.ok) {
      return { ok: false, reason: 'invalid_preferences', currentRevision: null }
    }
    const current = await this.readCurrentV2()
    if (signal?.aborted) {
      return {
        ok: false,
        reason: 'write_failed',
        currentRevision: current.kind === 'ready' ? current.preferences.revision : null
      }
    }
    if (current.kind === 'future_version') {
      return { ok: false, reason: 'future_version', currentRevision: null }
    }
    if (current.kind === 'io_error') {
      return { ok: false, reason: 'write_failed', currentRevision: null }
    }
    if (current.kind === 'ready' && current.preferences.revision !== expectedRevision) {
      return {
        ok: false,
        reason: 'stale_revision',
        currentRevision: current.preferences.revision
      }
    }
    if (current.kind === 'absent' && expectedRevision !== 0) {
      return { ok: false, reason: 'stale_revision', currentRevision: 0 }
    }

    const revision = current.kind === 'corrupt' ? 1 : expectedRevision + 1
    const preferences: LanguagePreferencesV2 = { ...validation.preferences, revision }
    const temporary = join(
      this.userDataDirectory,
      `.language-preferences-v2.${process.pid}.${this.now()}.tmp`
    )
    let temporaryExists = false
    try {
      signal?.throwIfAborted()
      const file = await open(temporary, 'wx', 0o600)
      temporaryExists = true
      try {
        signal?.throwIfAborted()
        await file.writeFile(canonicalPreferencesBytes(preferences))
        await file.sync()
      } finally {
        await file.close()
      }
      signal?.throwIfAborted()
      if (current.kind === 'corrupt') {
        await rename(this.v2Path, `${this.v2Path}.corrupt-${this.now()}`)
      }
      signal?.throwIfAborted()
      await rename(temporary, this.v2Path)
      temporaryExists = false
      const directory = await open(this.userDataDirectory, 'r')
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
      return { ok: true, preferences }
    } catch {
      if (temporaryExists) await unlink(temporary).catch(() => undefined)
      return {
        ok: false,
        reason: 'write_failed',
        currentRevision: current.kind === 'ready' ? current.preferences.revision : null
      }
    }
  }
}
