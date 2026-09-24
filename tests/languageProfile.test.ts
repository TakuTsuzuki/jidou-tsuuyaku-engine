import { describe, expect, it } from 'vitest'
import {
  canonicalizeEnabledLanguages,
  createFreshLanguageDraft,
  headerLanguageOptions,
  migrateLegacyLanguageSettings,
  searchLanguages,
  summarizePairCapability,
  validateLanguageProfile,
  type LanguageProfileV1
} from '../src/shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'
import { productionLanguageCatalog } from '../src/shared/languageCatalog'

function profile(overrides: Partial<LanguageProfileV1> = {}): LanguageProfileV1 {
  return {
    schemaVersion: 1,
    catalogRevision: catalogFixture.identity.catalogRevision,
    catalogManifestSha256: catalogFixture.identity.catalogManifestSha256,
    status: 'complete',
    primaryLanguage: 'ja',
    enabledLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
    defaultMeetingLanguage: 'en',
    preferredMode: 'simultaneous',
    ...overrides
  }
}

describe('T104 Phase A: catalog/profile/migration', () => {
  it('consumes the generated qualified Core-12 catalog without exposing suspended routes', () => {
    expect(productionLanguageCatalog.listed).toHaveLength(12)
    expect(productionLanguageCatalog.identity.catalogRevision).toBe('2026-08-23.2')
    expect(productionLanguageCatalog.acceptedPredecessors).toHaveLength(1)
    expect(productionLanguageCatalog.capabilities).toHaveLength(98)
  })
  it('keeps exact Core-12 fixture metadata without contradictory listed/tombstone IDs', () => {
    expect(catalogFixture.listed).toHaveLength(12)
    expect(new Set(catalogFixture.listed.map((l) => l.id)).size).toBe(12)
    expect(new Set(catalogFixture.listed.map((l) => l.labelJa)).size).toBe(12)
    expect(catalogFixture.listed.map((l) => l.id).slice(0, 4)).toEqual(['en', 'ja', 'zh-Hans', 'ko'])
    expect(catalogFixture.listed.some((l) => String(l.id) === 'xx-suspended')).toBe(false)
    expect(catalogFixture.tombstones).toEqual([])
    expect(new Set(catalogFixture.listed.map((language) => language.id)).size).toBe(12)
  })

  it('accepts a valid interpretation profile and rejects structural or capability errors', () => {
    expect(validateLanguageProfile(profile(), catalogFixture)).toEqual({ ok: true })
    const invalid = [
      profile({ enabledLanguages: [] }),
      profile({ enabledLanguages: ['ja', 'en', 'en'] }),
      { ...profile(), enabledLanguages: ['ja', 'unknown'] },
      { ...profile(), enabledLanguages: ['ja', 'xx-suspended'] },
      profile({ primaryLanguage: 'fr', enabledLanguages: ['ja', 'en'] }),
      profile({ defaultMeetingLanguage: 'fr' }),
      profile({ defaultMeetingLanguage: 'ja' }),
      profile({ preferredMode: 'auto' as never })
    ]
    // Deliberately malformed persisted profiles exercise runtime validation beyond the static contract.
    for (const candidate of invalid) expect(validateLanguageProfile(candidate as LanguageProfileV1, catalogFixture).ok).toBe(false)
  })

  it('canonicalizes enabled languages by catalog order without silently adding languages', () => {
    expect(canonicalizeEnabledLanguages(['ko', 'ja', 'en'], catalogFixture)).toEqual(['en', 'ja', 'ko'])
  })

  it.each([
    ['ja-JP', 'ja', ['ja', 'en', 'zh-Hans', 'ko']],
    ['en-US', 'en', ['en']],
    ['ko-KR', 'ko', ['ko']],
    ['zh-CN', 'zh-Hans', ['zh-Hans']],
    ['zh-Hans', 'zh-Hans', ['zh-Hans']],
    ['zh-TW', null, []],
    ['zh-Hant', null, []],
    ['eo', null, []]
  ])('creates a conservative fresh draft for %s', (locale, primary, enabled) => {
    const draft = createFreshLanguageDraft(locale, catalogFixture)
    expect(draft.primaryLanguage).toBe(primary)
    expect(draft.enabledLanguages).toEqual(enabled)
    expect(draft.defaultMeetingLanguage).toBeNull()
  })

  it('migrates concrete legacy pairs losslessly, maps zh, never adds ko, and blocks auto/future', () => {
    expect(migrateLegacyLanguageSettings({ myLang: 'ja', meetingLang: 'zh' }, catalogFixture)).toMatchObject({
      kind: 'needs_setup',
      reason: 'legacy_pair',
      draft: { primaryLanguage: 'ja', enabledLanguages: ['ja', 'zh-Hans'], defaultMeetingLanguage: 'zh-Hans' }
    })
    expect(migrateLegacyLanguageSettings({ myLang: 'ja', meetingLang: 'auto' }, catalogFixture)).toMatchObject({
      kind: 'needs_setup',
      reason: 'legacy_auto_requires_target'
    })
    expect(migrateLegacyLanguageSettings({ schemaVersion: 2 }, catalogFixture)).toEqual({
      kind: 'future_version',
      foundVersion: 2
    })
  })

  it('uses the accepted OS locale only for a fresh install suggestion', () => {
    expect(migrateLegacyLanguageSettings({}, catalogFixture, 'ja-JP')).toMatchObject({
      kind: 'needs_setup',
      reason: 'fresh_install',
      draft: { primaryLanguage: 'ja', enabledLanguages: ['ja', 'en', 'zh-Hans', 'ko'] }
    })
    expect(migrateLegacyLanguageSettings({}, catalogFixture, 'zh-Hant')).toMatchObject({
      draft: { primaryLanguage: null, enabledLanguages: [] }
    })
    expect(migrateLegacyLanguageSettings({}, catalogFixture, 'eo')).toMatchObject({
      draft: { primaryLanguage: null, enabledLanguages: [] }
    })
  })

  it('loads only exact current/accepted catalog identities and never orders revision strings', () => {
    expect(validateLanguageProfile(profile(), catalogFixture)).toEqual({ ok: true })
    expect(validateLanguageProfile(profile({ catalogManifestSha256: 'b'.repeat(64) }), catalogFixture)).toMatchObject({ ok: false, reason: 'catalog_integrity_error' })
    expect(validateLanguageProfile(profile({ catalogRevision: '9999' }), catalogFixture)).toMatchObject({ ok: false, reason: 'catalog_update_required' })
  })

  it('derives header options from enabled available languages plus an explicit active pin', () => {
    expect(headerLanguageOptions(profile({ enabledLanguages: ['ja', 'en'] }), catalogFixture, ['ko']).map((o) => [o.id, o.pinned])).toEqual([
      ['en', false], ['ja', false], ['ko', true]
    ])
  })

  it('supports label/endonym/alias/region search and pair-relative capability summaries', () => {
    expect(searchLanguages('한국', catalogFixture).map((l) => l.id)).toEqual(['ko'])
    expect(searchLanguages('Tagalog', catalogFixture)).toEqual([])
    expect(searchLanguages('southeast_asia', catalogFixture).some((l) => l.id === 'vi')).toBe(true)
    expect(summarizePairCapability('ja', 'ko', catalogFixture)).toMatchObject({
      available: true,
      label: '✓ ビジネス品質確認済み'
    })
    expect(summarizePairCapability('en', 'ko', catalogFixture)).toMatchObject({
      available: true,
      label: '利用可能'
    })
  })
})
