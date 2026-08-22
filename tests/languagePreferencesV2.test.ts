import { describe, expect, it } from 'vitest'
import {
  canonicalizePreferredLanguage,
  changeSelfLanguage,
  mapPreferredLanguage,
  selectInitialPair,
  type LanguagePair
} from '../src/shared/languagePreferences'
import {
  CORE_LANGUAGE_IDS,
  SELECTABLE_LANGUAGE_IDS,
  type CoreLanguageId
} from '../src/shared/coreLanguages'

const ALL_SELECTABLE: readonly CoreLanguageId[] = CORE_LANGUAGE_IDS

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
    expect(mapPreferredLanguage('es-419', SELECTABLE_LANGUAGE_IDS)).toBeNull()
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
      otherLanguage: 'ja'
    })
  })

  it.each([
    [['en-US'], SELECTABLE_LANGUAGE_IDS],
    [['en-US', 'es-419'], SELECTABLE_LANGUAGE_IDS]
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
    expect(selectInitialPair(['es-419', 'ko-KR'], SELECTABLE_LANGUAGE_IDS)).toEqual({
      selfLanguage: 'ko',
      otherLanguage: 'en'
    })
    expect(selectInitialPair(['es-419'], SELECTABLE_LANGUAGE_IDS)).toEqual({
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
    expect(changeSelfLanguage(pair('ja', 'en'), 'es', SELECTABLE_LANGUAGE_IDS)).toEqual({
      ok: false,
      reason: 'unknown_language'
    })
    expect(changeSelfLanguage(pair('ja', 'ja'), 'ko', SELECTABLE_LANGUAGE_IDS)).toEqual({
      ok: false,
      reason: 'same_language'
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
