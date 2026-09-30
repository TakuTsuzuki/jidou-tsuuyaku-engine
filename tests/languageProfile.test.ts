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
import { CORE_LANGUAGE_IDS, SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'
import { selectApplicationForProcessingMode } from '../src/main/language/runtimeCatalog'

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
    expect(productionLanguageCatalog.identity.catalogRevision).toBe('2026-09-30.1')
    // 2026-09-30 全組化の直前の revision を受け入れ、保存済みプロファイルを catalog_update_required にしない。
    expect((productionLanguageCatalog.acceptedPredecessors ?? []).map((identity) => identity.catalogRevision)).toEqual(['2026-07-20.1', '2026-08-23.2'])
    // owner 指示 2026-09-30: 製品12言語の順序付き全132組。direct 132組×3モード + local 72組(端末内翻訳の9言語)×2モード。relay は suspended。
    expect(productionLanguageCatalog.capabilities).toHaveLength(132 * 3 + 72 * 2)
    expect(productionLanguageCatalog.capabilities.some((capability) => capability.path === 'relay')).toBe(false)
  })

  it('owner 指示 2026-09-30: 英語を含まない組も含め、製品12言語の全組で direct の listen/逐次/同時が成立する', () => {
    const available = (source: string, target: string, mode: string, path: string) =>
      productionLanguageCatalog.capabilities.some((capability) =>
        capability.source === source && capability.target === target && capability.mode === mode && capability.path === path)
    for (const source of CORE_LANGUAGE_IDS) {
      for (const target of CORE_LANGUAGE_IDS) {
        if (source === target) continue
        for (const mode of ['listen', 'consecutive', 'simultaneous']) {
          expect(available(source, target, mode, 'direct'), `${source}->${target}/${mode}/direct`).toBe(true)
        }
      }
    }
    // 最優先: 自分=日本語・相手=中国語(と逆)。同時通訳は cloud(direct)で、逐次は端末内でも選べる。
    for (const [myLanguage, meetingLanguage] of [['ja', 'zh-Hans'], ['zh-Hans', 'ja']] as const) {
      const simultaneous = selectApplicationForProcessingMode({ myLanguage, meetingLanguage }, 'simultaneous', 'cloud', 'direct', productionLanguageCatalog)
      expect(simultaneous.applications.cloud).toMatchObject({ kind: 'required', path: 'direct' })
      const consecutive = selectApplicationForProcessingMode({ myLanguage, meetingLanguage }, 'consecutive', 'local', false, productionLanguageCatalog)
      expect(consecutive.applications.local).toMatchObject({ kind: 'required' })
      expect(validateLanguageProfile({
        schemaVersion: 1,
        catalogRevision: productionLanguageCatalog.identity.catalogRevision,
        catalogManifestSha256: productionLanguageCatalog.identity.catalogManifestSha256,
        status: 'complete',
        primaryLanguage: myLanguage,
        enabledLanguages: ['ja', 'zh-Hans'],
        defaultMeetingLanguage: meetingLanguage,
        preferredMode: 'simultaneous'
      } as LanguageProfileV1, productionLanguageCatalog)).toEqual({ ok: true })
    }
    // 選択可能な言語(Apple SpeechAnalyzer 対応)同士は、全組で同時通訳(direct)を選べる。
    for (const myLanguage of SELECTABLE_LANGUAGE_IDS) {
      for (const meetingLanguage of SELECTABLE_LANGUAGE_IDS) {
        if (myLanguage === meetingLanguage) continue
        expect(() => selectApplicationForProcessingMode({ myLanguage, meetingLanguage }, 'simultaneous', 'cloud', 'direct', productionLanguageCatalog),
          `${myLanguage}/${meetingLanguage}`).not.toThrow()
      }
    }
  })

  it('全組化の直前 revision(2026-08-23.2)で保存したプロファイルを catalog_update_required にしない', () => {
    const predecessor = (productionLanguageCatalog.acceptedPredecessors ?? []).find((identity) => identity.catalogRevision === '2026-08-23.2')!
    expect(predecessor.catalogManifestSha256).toBe('67de002c61ad75fd68a43c04d719c219a59a7cccaaedda04b61ef242add5dde0')
    expect(validateLanguageProfile({
      schemaVersion: 1,
      catalogRevision: predecessor.catalogRevision,
      catalogManifestSha256: predecessor.catalogManifestSha256,
      status: 'complete',
      primaryLanguage: 'ja',
      enabledLanguages: ['en', 'ja'],
      defaultMeetingLanguage: 'en',
      preferredMode: 'simultaneous'
    } as LanguageProfileV1, productionLanguageCatalog)).toEqual({ ok: true })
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
