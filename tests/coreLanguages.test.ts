import { describe, expect, it } from 'vitest'
import {
  CORE_LANGUAGE_IDS,
  CORE_LANGUAGE_METADATA,
  SELECTABLE_LANGUAGE_IDS,
  isCoreLanguageId,
  isSelectableLanguageId
} from '../src/shared/coreLanguages'

const EXPECTED_CORE = [
  'en',
  'ja',
  'zh-Hans',
  'ko',
  'es',
  'fr',
  'de',
  'pt-BR',
  'hi',
  'id',
  'vi',
  'ar'
] as const

describe('Language Settings V2 Phase 1: exact language boundary', () => {
  it('defines exact unique Core-12 and the currently qualified release-selectable subset', () => {
    expect(CORE_LANGUAGE_IDS).toEqual(EXPECTED_CORE)
    expect(new Set(CORE_LANGUAGE_IDS).size).toBe(12)
    expect(SELECTABLE_LANGUAGE_IDS).toEqual(['en', 'ja', 'zh-Hans', 'ko'])
    expect(SELECTABLE_LANGUAGE_IDS.every((id) => CORE_LANGUAGE_IDS.includes(id))).toBe(true)
    expect(SELECTABLE_LANGUAGE_IDS).toContain('en')
  })

  it('uses canonical BCP 47 product IDs', () => {
    expect(CORE_LANGUAGE_IDS.map((id) => Intl.getCanonicalLocales(id)[0])).toEqual(CORE_LANGUAGE_IDS)
  })

  it('provides exact label, endonym, and text direction metadata without 57-catalog fields', () => {
    expect(Object.keys(CORE_LANGUAGE_METADATA)).toEqual(EXPECTED_CORE)
    for (const id of EXPECTED_CORE) {
      const metadata = CORE_LANGUAGE_METADATA[id]
      expect(metadata.id).toBe(id)
      expect(metadata.labelJa.length).toBeGreaterThan(0)
      expect(metadata.endonym.length).toBeGreaterThan(0)
      expect(metadata.direction).toMatch(/^(ltr|rtl)$/)
      expect(Object.keys(metadata).sort()).toEqual(['direction', 'endonym', 'id', 'labelJa'])
    }
    expect(CORE_LANGUAGE_METADATA.ar).toMatchObject({ endonym: 'العربية', direction: 'rtl' })
    expect(CORE_LANGUAGE_METADATA.en.direction).toBe('ltr')
  })

  it('validates unknown input without throwing', () => {
    for (const id of EXPECTED_CORE) expect(isCoreLanguageId(id)).toBe(true)
    for (const id of SELECTABLE_LANGUAGE_IDS) expect(isSelectableLanguageId(id)).toBe(true)
    for (const value of ['af', 'ru', 'zh-Hant', '', null, undefined, {}, [], 12]) {
      expect(() => isCoreLanguageId(value)).not.toThrow()
      expect(() => isSelectableLanguageId(value)).not.toThrow()
      expect(isCoreLanguageId(value)).toBe(false)
      expect(isSelectableLanguageId(value)).toBe(false)
    }
    for (const id of EXPECTED_CORE.filter((candidate) => !SELECTABLE_LANGUAGE_IDS.includes(candidate as never))) {
      expect(isSelectableLanguageId(id)).toBe(false)
    }
  })
})
