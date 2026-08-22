import { open, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import {
  migrateLegacyLanguageSettings,
  validateLanguageProfile,
  type LanguageCatalog,
  type LanguageProfileState
} from '../../shared/languageProfile'
import type { LanguageSettingsRepository, PersistedLanguageSettingsV1 } from './LanguageController'

function isPersistedSettings(value: unknown): value is PersistedLanguageSettingsV1 {
  if (!value || typeof value !== 'object') return false
  const settings = value as Partial<PersistedLanguageSettingsV1>
  return (
    !!settings.languageProfile &&
    !!settings.preferredPair &&
    typeof settings.preferredMode === 'string' &&
    Number.isSafeInteger(settings.snapshotRevision) &&
    (settings.snapshotRevision ?? -1) >= 0
  )
}

function invalidProfileState(catalog: LanguageCatalog, locale: string): Extract<LanguageProfileState, { kind: 'needs_setup' }> {
  const migrated = migrateLegacyLanguageSettings({}, catalog, locale)
  if (migrated.kind !== 'needs_setup') throw new Error('unreachable')
  return { ...migrated, reason: 'invalid_profile' }
}

/** Separate language subtree. Unknown/future bytes are never merged or overwritten. */
export class LanguageSettingsStore implements LanguageSettingsRepository {
  private readonly path: string

  constructor(
    private readonly userDataDirectory: string,
    private readonly catalog: LanguageCatalog,
    private readonly locale = ''
  ) {
    this.path = join(userDataDirectory, 'language-settings.json')
  }

  async load(legacy: Record<string, unknown>): Promise<LanguageProfileState> {
    let raw: Buffer
    try {
      raw = await readFile(this.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return migrateLegacyLanguageSettings(legacy, this.catalog, this.locale)
      }
      return { kind: 'read_error', retryable: true }
    }
    let value: unknown
    try {
      value = JSON.parse(raw.toString('utf8'))
    } catch {
      return invalidProfileState(this.catalog, this.locale)
    }
    const version = (value as { schemaVersion?: unknown } | null)?.schemaVersion
    if (typeof version === 'number' && Number.isSafeInteger(version) && version > 1) {
      return { kind: 'future_version', foundVersion: version }
    }
    if (!isPersistedSettings(value)) {
      return invalidProfileState(this.catalog, this.locale)
    }
    const validation = validateLanguageProfile(value.languageProfile, this.catalog)
    if (!validation.ok) {
      if (validation.reason === 'catalog_integrity_error') return { kind: 'catalog_integrity_error' }
      if (validation.reason === 'catalog_update_required') {
        return {
          kind: 'catalog_update_required',
          foundRevision: value.languageProfile.catalogRevision,
          currentRevision: this.catalog.identity.catalogRevision
        }
      }
      return invalidProfileState(this.catalog, this.locale)
    }
    if (
      value.preferredPair.myLanguage !== value.languageProfile.primaryLanguage ||
      value.preferredPair.meetingLanguage !== value.languageProfile.defaultMeetingLanguage ||
      value.preferredMode !== value.languageProfile.preferredMode
    ) {
      return invalidProfileState(this.catalog, this.locale)
    }
    return { kind: 'ready', profile: value.languageProfile }
  }

  async write(value: PersistedLanguageSettingsV1): Promise<void> {
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    const temporary = join(this.userDataDirectory, `.language-settings.${process.pid}.${Date.now()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, this.path)
    const directory = await open(this.userDataDirectory, 'r')
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  }
}
