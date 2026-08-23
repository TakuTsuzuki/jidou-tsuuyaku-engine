import { describe, expect, it } from 'vitest'
import {
  canonicalizePreferredLanguage,
  changeSelfLanguage,
  mapPreferredLanguage,
  migrateLanguagePreferencesV1,
  parseLanguagePreferencesV2,
  selectInitialPair,
  type LanguagePair
} from '../src/shared/languagePreferences'
import {
  CORE_LANGUAGE_IDS,
  SELECTABLE_LANGUAGE_IDS,
  type CoreLanguageId
} from '../src/shared/coreLanguages'

const ALL_SELECTABLE: readonly CoreLanguageId[] = CORE_LANGUAGE_IDS
const FOUR_LANGUAGE_SUBSET = ['en', 'ja', 'zh-Hans', 'ko'] as const

describe('Language Settings V2 Phase 1: macOS locale normalization', () => {
  it.each([
    ['JA_jp', 'ja-JP'],
    ['zh_hans_jp', 'zh-Hans-JP'],
    ['PT_br', 'pt-BR'],
    ['in_ID', 'id-ID']
  ])('canonicalizes %s as %s without content inference', (raw, expected) => {
    expect(canonicalizePreferredLanguage(raw)).toBe(expected)
  })

  it.each(['', 'not a locale', 'en--US', null, undefined, {}, 1])(
    'returns null for malformed input %j without throwing',
    (raw) => {
      expect(() => canonicalizePreferredLanguage(raw)).not.toThrow()
      expect(canonicalizePreferredLanguage(raw)).toBeNull()
    }
  )

  it.each([
    ['en', 'en'], ['en-US', 'en'],
    ['ja', 'ja'], ['ja-JP', 'ja'],
    ['zh-Hans', 'zh-Hans'], ['zh-Hans-JP', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['zh-SG', 'zh-Hans'],
    ['ko', 'ko'], ['ko-KR', 'ko'],
    ['es', 'es'], ['es-419', 'es'],
    ['fr', 'fr'], ['fr-CA', 'fr'],
    ['de', 'de'], ['de-AT', 'de'],
    ['pt-BR', 'pt-BR'],
    ['hi', 'hi'], ['hi-IN', 'hi'],
    ['id', 'id'], ['id-ID', 'id'],
    ['vi', 'vi'], ['vi-VN', 'vi'],
    ['ar', 'ar'], ['ar-EG', 'ar']
  ] as const)('maps supported canonical tag %s to %s', (tag, expected) => {
    expect(mapPreferredLanguage(tag, ALL_SELECTABLE)).toBe(expected)
  })

  it.each(['zh-Hant', 'zh-Hant-TW', 'zh-TW', 'zh-HK', 'zh-JP', 'zh', 'pt-PT', 'pt', 'pt-AO', 'ru-RU'])(
    'does not infer an unsupported product language from %s',
    (tag) => {
      expect(mapPreferredLanguage(tag, ALL_SELECTABLE)).toBeNull()
    }
  )

  it('filters otherwise supported mappings through the supplied selectable set', () => {
    expect(mapPreferredLanguage('es-419', SELECTABLE_LANGUAGE_IDS)).toBe('es')
    expect(mapPreferredLanguage('es-419', FOUR_LANGUAGE_SUBSET)).toBeNull()
    expect(mapPreferredLanguage('ja-JP', SELECTABLE_LANGUAGE_IDS)).toBe('ja')
  })
})

describe('Language Settings V2 Phase 1: initial pair selection', () => {
  it('uses Japanese with English as the initial counterpart', () => {
    expect(selectInitialPair(['ja-JP'], SELECTABLE_LANGUAGE_IDS)).toEqual({
      selfLanguage: 'ja',
      otherLanguage: 'en'
    })
  })

  it('uses the next non-English preference as counterpart when self is English', () => {
    expect(selectInitialPair(['en-US', 'es-419'], ALL_SELECTABLE)).toEqual({
      selfLanguage: 'en',
      otherLanguage: 'es'
    })
    expect(selectInitialPair(['en-US', 'ja-JP'], SELECTABLE_LANGUAGE_IDS)).toEqual({
      selfLanguage: 'en',
      otherLanguage: 'ja'
    })
    expect(selectInitialPair(['en-US', 'es-419', 'ja-JP'], SELECTABLE_LANGUAGE_IDS)).toEqual({
      selfLanguage: 'en',
      otherLanguage: 'es'
    })
  })

  it.each([
    [['en-US'], SELECTABLE_LANGUAGE_IDS],
    [['en-US', 'es-419'], ['en'] as const]
  ] as const)('keeps other null when no non-English preference is selectable for %j', (preferred, selectable) => {
    expect(selectInitialPair(preferred, selectable)).toEqual({
      selfLanguage: 'en',
      otherLanguage: null
    })
  })

  it.each([
    [['zh-Hans-JP'], { selfLanguage: 'zh-Hans', otherLanguage: 'en' }],
    [['zh-CN'], { selfLanguage: 'zh-Hans', otherLanguage: 'en' }],
    [['zh-SG'], { selfLanguage: 'zh-Hans', otherLanguage: 'en' }],
    [['pt-BR'], { selfLanguage: 'pt-BR', otherLanguage: 'en' }],
    [['id-ID'], { selfLanguage: 'id', otherLanguage: 'en' }],
    [['in-ID'], { selfLanguage: 'id', otherLanguage: 'en' }]
  ] as const)('preserves the exact mapping table for %j', (preferred, expected) => {
    expect(selectInitialPair(preferred, ALL_SELECTABLE)).toEqual(expected)
  })

  it.each([
    { preferred: [] },
    { preferred: ['not a locale'] },
    { preferred: ['zh-Hant', 'zh-TW', 'zh-HK', 'zh'] },
    { preferred: ['pt-PT', 'pt'] }
  ])('falls back to English without inventing an other language for $preferred', ({ preferred }) => {
    expect(selectInitialPair(preferred, ALL_SELECTABLE)).toEqual({
      selfLanguage: 'en',
      otherLanguage: null
    })
  })

  it('skips a mapped but non-selectable language and keeps preference order', () => {
    expect(selectInitialPair(['es-419', 'ko-KR'], FOUR_LANGUAGE_SUBSET)).toEqual({
      selfLanguage: 'ko',
      otherLanguage: 'en'
    })
    expect(selectInitialPair(['es-419'], FOUR_LANGUAGE_SUBSET)).toEqual({
      selfLanguage: 'en',
      otherLanguage: null
    })
  })

  it('fails the build invariant when English is not selectable', () => {
    expect(() => selectInitialPair(['ja-JP'], ['ja', 'ko'])).toThrowError('english_unavailable')
  })
})

describe('Language Settings V2 Phase 1: sticky pair changes', () => {
  const pair = (selfLanguage: CoreLanguageId, otherLanguage: CoreLanguageId | null): LanguagePair => ({
    selfLanguage,
    otherLanguage
  })

  const expectValidPair = (value: LanguagePair): void => {
    expect(value.otherLanguage === null || value.selfLanguage !== value.otherLanguage).toBe(true)
  }

  it('atomically swaps when self changes to the current other language', () => {
    const result = changeSelfLanguage(pair('ja', 'en'), 'en', SELECTABLE_LANGUAGE_IDS)
    expect(result).toEqual({
      ok: true,
      changed: true,
      pair: pair('en', 'ja')
    })
    if (result.ok) expectValidPair(result.pair)
  })

  it('preserves the other language for a different self and when other is null', () => {
    const changedWithOther = changeSelfLanguage(pair('ja', 'en'), 'ko', SELECTABLE_LANGUAGE_IDS)
    expect(changedWithOther).toEqual({
      ok: true,
      changed: true,
      pair: pair('ko', 'en')
    })
    const changedWithoutOther = changeSelfLanguage(pair('en', null), 'ja', SELECTABLE_LANGUAGE_IDS)
    expect(changedWithoutOther).toEqual({
      ok: true,
      changed: true,
      pair: pair('ja', null)
    })
    if (changedWithOther.ok) expectValidPair(changedWithOther.pair)
    if (changedWithoutOther.ok) expectValidPair(changedWithoutOther.pair)
  })

  it('returns a typed no-op for the current self language', () => {
    const result = changeSelfLanguage(pair('ja', 'en'), 'ja', SELECTABLE_LANGUAGE_IDS)
    expect(result).toEqual({
      ok: true,
      changed: false,
      pair: pair('ja', 'en')
    })
    if (result.ok) expectValidPair(result.pair)
  })

  it('rejects unknown, non-selectable, and invalid current pairs without producing same-language output', () => {
    expect(changeSelfLanguage(pair('ja', 'en'), 'es', FOUR_LANGUAGE_SUBSET)).toEqual({
      ok: false,
      reason: 'unknown_language'
    })
    // S46: 同一ペアからの変更は正常動作(swap規則: next(ko)≠other(ja)なのでselfのみ変更)
    expect(changeSelfLanguage(pair('ja', 'ja'), 'ko', SELECTABLE_LANGUAGE_IDS)).toEqual({
      ok: true,
      changed: true,
      pair: pair('ko', 'ja')
    })
    expect(changeSelfLanguage(pair('ja', 'en'), 'unknown', SELECTABLE_LANGUAGE_IDS)).toEqual({
      ok: false,
      reason: 'unknown_language'
    })
  })

  it('does not recompute an already saved V2 pair from a later OS language list', () => {
    const savedSystemPair = pair('ko', 'en')
    const savedUserPair = pair('ja', 'en')
    expect(savedSystemPair).toEqual(pair('ko', 'en'))
    expect(savedUserPair).toEqual(pair('ja', 'en'))
    expect(selectInitialPair(['fr-FR'], ALL_SELECTABLE)).not.toEqual(savedSystemPair)
    expect(selectInitialPair(['de-DE'], ALL_SELECTABLE)).not.toEqual(savedUserPair)
  })
})

describe('Language Settings V2 Phase 2: untrusted V2 parser', () => {
  const valid = {
    schemaVersion: 2,
    revision: 0,
    selfLanguage: 'ja',
    otherLanguage: 'en',
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  } as const

  it('accepts every exact field and preserves a finite migration mtime', () => {
    expect(parseLanguagePreferencesV2(valid)).toEqual({ ok: true, preferences: valid })
    const migrated = { ...valid, revision: 9, selfLanguageSource: 'user', v1MtimeAtMigration: 1234.5 }
    expect(parseLanguagePreferencesV2(migrated)).toEqual({ ok: true, preferences: migrated })
  })

  it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid revision %s',
    (revision) => {
      expect(parseLanguagePreferencesV2({ ...valid, revision })).toEqual({ ok: false, reason: 'invalid_field' })
    }
  )

  it.each([
    { ...valid, schemaVersion: 1 },
    { ...valid, selfLanguageSource: 'auto' },
    { ...valid, v1MtimeAtMigration: -1 },
    { ...valid, v1MtimeAtMigration: '1' }
  ])('rejects invalid current-schema fields', (raw) => {
    expect(parseLanguagePreferencesV2(raw)).toEqual({ ok: false, reason: 'invalid_field' })
  })

  it('S46: 同一言語ペアは正当として読み込む(議事録モード)', () => {
    const result = parseLanguagePreferencesV2({ ...valid, selfLanguage: 'ja', otherLanguage: 'ja' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.preferences.selfLanguage).toBe('ja')
      expect(result.preferences.otherLanguage).toBe('ja')
    }
  })

  it.each([
    { ...valid, selfLanguage: 'ru' },
    { ...valid, otherLanguage: 'zh-Hant' },
    { ...valid, otherLanguage: 'auto' }
  ])('rejects unknown persistent language IDs', (raw) => {
    expect(parseLanguagePreferencesV2(raw)).toEqual({ ok: false, reason: 'unknown_language' })
  })

  it.each([null, undefined, '', '{bad', [], 1])('classifies non-object input as parse_error', (raw) => {
    expect(parseLanguagePreferencesV2(raw)).toEqual({ ok: false, reason: 'parse_error' })
  })

  it('classifies a future schema without accepting or rewriting it', () => {
    expect(parseLanguagePreferencesV2({ schemaVersion: 3, opaque: 'keep' })).toEqual({
      ok: false,
      reason: 'future_version'
    })
  })
})

describe('Language Settings V2 Phase 2: V1 migration candidates', () => {
  const migrate = (overrides: Partial<Parameters<typeof migrateLanguagePreferencesV1>[0]> = {}) =>
    migrateLanguagePreferencesV1({
      languageSettings: null,
      legacySettings: null,
      preferredSystemLanguages: ['ja-JP'],
      selectableLanguages: SELECTABLE_LANGUAGE_IDS,
      v1MtimeAtMigration: null,
      ...overrides
    })

  it('migrates the profile-store pair losslessly with user source and mtime', () => {
    expect(migrate({
      languageSettings: {
        schemaVersion: 1,
        languageProfile: { primaryLanguage: 'ja', defaultMeetingLanguage: 'ko' }
      },
      legacySettings: { myLang: 'en', meetingLang: 'ja' },
      v1MtimeAtMigration: 1234.5
    })).toEqual({
      preferences: {
        schemaVersion: 2,
        revision: 0,
        selfLanguage: 'ja',
        otherLanguage: 'ko',
        selfLanguageSource: 'user',
        v1MtimeAtMigration: 1234.5
      },
      issue: 'none'
    })
  })

  it('maps the legacy zh alias and repairs invalid/same other without changing self', () => {
    expect(migrate({ languageSettings: { primaryLanguage: 'zh', defaultMeetingLanguage: 'zh' } })).toMatchObject({
      preferences: { selfLanguage: 'zh-Hans', otherLanguage: 'en', selfLanguageSource: 'user' },
      issue: 'none'
    })
    expect(migrate({ languageSettings: { primaryLanguage: 'en', defaultMeetingLanguage: 'en' } })).toMatchObject({
      preferences: { selfLanguage: 'en', otherLanguage: 'ja', selfLanguageSource: 'user' }
    })
  })

  it('falls back to OS selection with a review issue for a core-external V1 self', () => {
    expect(migrate({
      languageSettings: { primaryLanguage: 'ru', defaultMeetingLanguage: 'en' },
      preferredSystemLanguages: ['ko-KR'],
      v1MtimeAtMigration: 777
    })).toEqual({
      preferences: {
        schemaVersion: 2,
        revision: 0,
        selfLanguage: 'ko',
        otherLanguage: 'en',
        selfLanguageSource: 'system',
        v1MtimeAtMigration: 777
      },
      issue: 'migration_review_required'
    })
  })

  it('uses settings.json only when language-settings.json has no migration pair', () => {
    expect(migrate({
      languageSettings: { schemaVersion: 1, unrelated: true },
      legacySettings: { myLang: 'en', meetingLang: 'zh' },
      preferredSystemLanguages: ['ja-JP'],
      v1MtimeAtMigration: 456
    })).toMatchObject({
      preferences: {
        selfLanguage: 'en',
        otherLanguage: 'zh-Hans',
        selfLanguageSource: 'user',
        v1MtimeAtMigration: 456
      },
      issue: 'none'
    })
  })

  it('creates a revision-zero system candidate when both V1 inputs are absent or unreadable', () => {
    expect(migrate()).toEqual({
      preferences: {
        schemaVersion: 2,
        revision: 0,
        selfLanguage: 'ja',
        otherLanguage: 'en',
        selfLanguageSource: 'system',
        v1MtimeAtMigration: null
      },
      issue: 'none'
    })
    expect(migrate({ languageSettings: '{bad', legacySettings: [] })).toEqual(migrate())
  })
})
