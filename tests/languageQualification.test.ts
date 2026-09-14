import { describe, expect, it } from 'vitest'
import { SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'
import {
  LANGUAGE_CAPABILITIES,
  LISTED_LANGUAGE_IDS
} from '../src/shared/generated/languageCapabilities'

describe('S11-9 release qualification publication gate', () => {
  it('publishes exactly the generated listed set and keeps evidence on every selectable language path', () => {
    expect(SELECTABLE_LANGUAGE_IDS).toEqual(LISTED_LANGUAGE_IDS.slice(0, 8))
    expect(SELECTABLE_LANGUAGE_IDS).toContain('zh-Hans')

    const released = LANGUAGE_CAPABILITIES.pair_capabilities.filter(
      (capability) =>
        capability.status === 'release_available' || capability.status === 'business_verified'
    )
    for (const language of SELECTABLE_LANGUAGE_IDS) {
      const paths = released.filter(
        (capability) => capability.source === language || capability.target === language
      )
      expect(paths.length, `${language} must have a released capability`).toBeGreaterThan(0)
      expect(paths.every((capability) => capability.evidence.id.trim().length > 0)).toBe(true)
    }
  })

  it('does not expose generated research-only languages as release-selectable', () => {
    const listed = new Set(LANGUAGE_CAPABILITIES.languages
      .filter((language) => language.status === 'listed')
      .map((language) => language.id))
    expect(SELECTABLE_LANGUAGE_IDS.every(language => listed.has(language))).toBe(true)
    for (const language of LANGUAGE_CAPABILITIES.languages) {
      if (language.status !== 'listed') expect(SELECTABLE_LANGUAGE_IDS).not.toContain(language.id as never)
    }
  })
})
