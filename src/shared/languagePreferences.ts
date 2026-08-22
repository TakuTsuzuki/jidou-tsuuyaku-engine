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

export type ChangeSelfLanguageResult =
  | { readonly ok: true; readonly changed: boolean; readonly pair: LanguagePair }
  | { readonly ok: false; readonly reason: 'unknown_language' | 'same_language' }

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
