import { isCoreLanguageId, type CoreLanguageId } from './coreLanguages'

export interface LanguagePreferencesV2 {
  readonly schemaVersion: 2
  readonly revision: number
  readonly selfLanguage: CoreLanguageId
  readonly otherLanguage: CoreLanguageId | null
  readonly selfLanguageSource: 'system' | 'user'
  readonly v1MtimeAtMigration: number | null
}

export interface LanguagePreferencesSnapshot {
  readonly hydration: 'loading' | 'ready' | 'read_error'
  readonly preferences: LanguagePreferencesV2
  readonly selectableLanguages: readonly CoreLanguageId[]
  readonly pending: boolean
  readonly issue: 'none' | 'save_failed' | 'migration_review_required' | 'v1_modified_after_rollback'
}

export interface LanguagePair {
  readonly selfLanguage: CoreLanguageId
  readonly otherLanguage: CoreLanguageId | null
}

export type LanguagePreferencesCommand =
  | {
      readonly kind: 'set_pair'
      readonly selfLanguage: CoreLanguageId
      readonly otherLanguage: CoreLanguageId | null
      readonly expectedRevision: number
    }
  | {
      readonly kind: 'set_self_language'
      readonly selfLanguage: CoreLanguageId
      readonly expectedRevision: number
    }

export type LanguagePreferencesCommandError =
  | 'invalid_command'
  | 'invalid_sender'
  | 'invalid_query'
  | 'unknown_language'
  | 'same_language'
  | 'stale_revision'
  | 'save_failed'
  | 'deadline_exceeded'
  | 'read_error'

export type LanguagePreferencesCommandResult =
  | { readonly ok: true; readonly snapshot: LanguagePreferencesSnapshot }
  | { readonly ok: false; readonly reason: LanguagePreferencesCommandError; readonly snapshot?: LanguagePreferencesSnapshot }

export type LanguagePreferencesSnapshotResult =
  | { readonly ok: true; readonly snapshot: LanguagePreferencesSnapshot }
  | { readonly ok: false; readonly reason: 'invalid_sender' | 'invalid_query' | 'read_error' | 'deadline_exceeded' }

export type ChangeSelfLanguageResult =
  | { readonly ok: true; readonly changed: boolean; readonly pair: LanguagePair }
  | { readonly ok: false; readonly reason: 'unknown_language' | 'same_language' }

export type ParseLanguagePreferencesV2Result =
  | { readonly ok: true; readonly preferences: LanguagePreferencesV2 }
  | { readonly ok: false; readonly reason: 'parse_error' | 'future_version' | 'unknown_language' | 'invalid_field' }

export interface MigrateLanguagePreferencesV1Input {
  readonly languageSettings: unknown
  readonly legacySettings: unknown
  readonly preferredSystemLanguages: readonly string[]
  readonly selectableLanguages: readonly CoreLanguageId[]
  readonly v1MtimeAtMigration: number | null
}

export interface MigratedLanguagePreferencesV1 {
  readonly preferences: LanguagePreferencesV2
  readonly issue: 'none' | 'migration_review_required'
}

function canonicalizeLegacyPrimaryLanguage(tag: string): string {
  const [primary, ...rest] = tag.split('-')
  return [primary.toLowerCase() === 'in' ? 'id' : primary, ...rest].join('-')
}

export function canonicalizePreferredLanguage(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  const normalized = canonicalizeLegacyPrimaryLanguage(raw.trim().replaceAll('_', '-'))
  try {
    return Intl.getCanonicalLocales(normalized)[0] ?? null
  } catch {
    return null
  }
}

function matchesLanguageFamily(tag: string, language: string): boolean {
  return tag === language || tag.startsWith(`${language}-`)
}

function mappedProductLanguage(tag: string): CoreLanguageId | null {
  if (matchesLanguageFamily(tag, 'en')) return 'en'
  if (matchesLanguageFamily(tag, 'ja')) return 'ja'
  if (tag === 'zh-Hans' || tag.startsWith('zh-Hans-') || tag === 'zh-CN' || tag === 'zh-SG') return 'zh-Hans'
  if (matchesLanguageFamily(tag, 'ko')) return 'ko'
  if (matchesLanguageFamily(tag, 'es')) return 'es'
  if (matchesLanguageFamily(tag, 'fr')) return 'fr'
  if (matchesLanguageFamily(tag, 'de')) return 'de'
  if (tag === 'pt-BR') return 'pt-BR'
  if (matchesLanguageFamily(tag, 'hi')) return 'hi'
  if (matchesLanguageFamily(tag, 'id')) return 'id'
  if (matchesLanguageFamily(tag, 'vi')) return 'vi'
  if (matchesLanguageFamily(tag, 'ar')) return 'ar'
  return null
}

export function mapPreferredLanguage(
  canonicalTag: string,
  selectableLanguages: readonly CoreLanguageId[]
): CoreLanguageId | null {
  const mapped = mappedProductLanguage(canonicalTag)
  return mapped !== null && selectableLanguages.includes(mapped) ? mapped : null
}

function mapPreferredLanguages(
  preferredSystemLanguages: readonly string[],
  selectableLanguages: readonly CoreLanguageId[]
): readonly CoreLanguageId[] {
  const mapped: CoreLanguageId[] = []
  for (const raw of preferredSystemLanguages) {
    const canonical = canonicalizePreferredLanguage(raw)
    if (canonical === null) continue
    const productLanguage = mapPreferredLanguage(canonical, selectableLanguages)
    if (productLanguage !== null) mapped.push(productLanguage)
  }
  return mapped
}

export function selectInitialPair(
  preferredSystemLanguages: readonly string[],
  selectableLanguages: readonly CoreLanguageId[]
): LanguagePair {
  if (!selectableLanguages.includes('en')) throw new Error('english_unavailable')

  const mapped = mapPreferredLanguages(preferredSystemLanguages, selectableLanguages)
  const selfLanguage = mapped[0] ?? 'en'
  if (selfLanguage !== 'en') return { selfLanguage, otherLanguage: 'en' }

  return {
    selfLanguage,
    otherLanguage: mapped.find((candidate) => candidate !== 'en') ?? null
  }
}

function isValidCurrentPair(current: LanguagePair, selectableLanguages: readonly CoreLanguageId[]): boolean {
  if (!isCoreLanguageId(current.selfLanguage) || !selectableLanguages.includes(current.selfLanguage)) return false
  if (current.otherLanguage === null) return true
  return isCoreLanguageId(current.otherLanguage) && selectableLanguages.includes(current.otherLanguage)
}

export function changeSelfLanguage(
  current: LanguagePair,
  next: unknown,
  selectableLanguages: readonly CoreLanguageId[]
): ChangeSelfLanguageResult {
  if (!isValidCurrentPair(current, selectableLanguages) || !isCoreLanguageId(next) || !selectableLanguages.includes(next)) {
    return { ok: false, reason: 'unknown_language' }
  }
  if (current.otherLanguage !== null && current.selfLanguage === current.otherLanguage) {
    return { ok: false, reason: 'same_language' }
  }
  if (next === current.selfLanguage) return { ok: true, changed: false, pair: current }
  if (next === current.otherLanguage) {
    return {
      ok: true,
      changed: true,
      pair: { selfLanguage: next, otherLanguage: current.selfLanguage }
    }
  }
  return {
    ok: true,
    changed: true,
    pair: { selfLanguage: next, otherLanguage: current.otherLanguage }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function parseLanguagePreferencesV2(raw: unknown): ParseLanguagePreferencesV2Result {
  if (!isPlainRecord(raw)) return { ok: false, reason: 'parse_error' }
  if (typeof raw.schemaVersion === 'number' && Number.isSafeInteger(raw.schemaVersion) && raw.schemaVersion > 2) {
    return { ok: false, reason: 'future_version' }
  }
  if (raw.schemaVersion !== 2) return { ok: false, reason: 'invalid_field' }
  if (!isCoreLanguageId(raw.selfLanguage)) return { ok: false, reason: 'unknown_language' }
  if (raw.otherLanguage !== null && !isCoreLanguageId(raw.otherLanguage)) {
    return { ok: false, reason: 'unknown_language' }
  }
  if (
    !Number.isSafeInteger(raw.revision) ||
    (raw.revision as number) < 0 ||
    (raw.selfLanguageSource !== 'system' && raw.selfLanguageSource !== 'user') ||
    (raw.v1MtimeAtMigration !== null &&
      (typeof raw.v1MtimeAtMigration !== 'number' ||
        !Number.isFinite(raw.v1MtimeAtMigration) ||
        raw.v1MtimeAtMigration < 0)) ||
    raw.selfLanguage === raw.otherLanguage
  ) {
    return { ok: false, reason: 'invalid_field' }
  }
  return {
    ok: true,
    preferences: {
      schemaVersion: 2,
      revision: raw.revision as number,
      selfLanguage: raw.selfLanguage,
      otherLanguage: raw.otherLanguage,
      selfLanguageSource: raw.selfLanguageSource,
      v1MtimeAtMigration: raw.v1MtimeAtMigration as number | null
    }
  }
}

function legacyLanguageId(value: unknown): CoreLanguageId | null {
  if (value === 'zh') return 'zh-Hans'
  return isCoreLanguageId(value) ? value : null
}

function nestedProfile(raw: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(raw)) return null
  return isPlainRecord(raw.languageProfile) ? raw.languageProfile : raw
}

function selectOtherLanguage(
  selfLanguage: CoreLanguageId,
  preferredSystemLanguages: readonly string[],
  selectableLanguages: readonly CoreLanguageId[]
): CoreLanguageId | null {
  if (selfLanguage !== 'en') return 'en'
  for (const raw of preferredSystemLanguages) {
    const canonical = canonicalizePreferredLanguage(raw)
    if (canonical === null) continue
    const mapped = mapPreferredLanguage(canonical, selectableLanguages)
    if (mapped !== null && mapped !== selfLanguage) return mapped
  }
  return null
}

function migrationMtime(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function migrateLanguagePreferencesV1(
  input: MigrateLanguagePreferencesV1Input
): MigratedLanguagePreferencesV1 {
  const profile = nestedProfile(input.languageSettings)
  const legacy = isPlainRecord(input.legacySettings) ? input.legacySettings : null
  const profileSelfRaw = profile?.primaryLanguage
  const legacySelfRaw = legacy?.myLang
  const selectedSelfRaw = typeof profileSelfRaw === 'string'
    ? profileSelfRaw
    : typeof legacySelfRaw === 'string'
      ? legacySelfRaw
      : null
  const selectedOtherRaw = typeof profileSelfRaw === 'string'
    ? profile?.defaultMeetingLanguage
    : typeof legacySelfRaw === 'string'
      ? legacy?.meetingLang
      : null
  const v1MtimeAtMigration = selectedSelfRaw === null ? null : migrationMtime(input.v1MtimeAtMigration)

  if (selectedSelfRaw !== null) {
    const selfLanguage = legacyLanguageId(selectedSelfRaw)
    if (selfLanguage !== null) {
      const migratedOther = legacyLanguageId(selectedOtherRaw)
      const otherLanguage = migratedOther !== null && migratedOther !== selfLanguage
        ? migratedOther
        : selectOtherLanguage(selfLanguage, input.preferredSystemLanguages, input.selectableLanguages)
      return {
        preferences: {
          schemaVersion: 2,
          revision: 0,
          selfLanguage,
          otherLanguage,
          selfLanguageSource: 'user',
          v1MtimeAtMigration
        },
        issue: 'none'
      }
    }

    const pair = selectInitialPair(input.preferredSystemLanguages, input.selectableLanguages)
    return {
      preferences: {
        schemaVersion: 2,
        revision: 0,
        ...pair,
        selfLanguageSource: 'system',
        v1MtimeAtMigration
      },
      issue: 'migration_review_required'
    }
  }

  const pair = selectInitialPair(input.preferredSystemLanguages, input.selectableLanguages)
  return {
    preferences: {
      schemaVersion: 2,
      revision: 0,
      ...pair,
      selfLanguageSource: 'system',
      v1MtimeAtMigration: null
    },
    issue: 'none'
  }
}
