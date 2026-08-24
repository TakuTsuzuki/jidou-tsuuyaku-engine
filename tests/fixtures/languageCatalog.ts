import seed from '../../../docs/contracts/language-target-catalog.seed.json'
import { CORE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { isKnownLanguageId } from '../../src/shared/languageProfile'
import type {
  AvailableCapability,
  LanguageCatalog,
  ListedLanguage
} from '../../src/shared/languageProfile'

const availableIds = new Set(CORE_LANGUAGE_IDS)
const coreOrder = new Map(CORE_LANGUAGE_IDS.map((id, index) => [id, index]))

const listed = seed.languages
  .filter((language) => availableIds.has(language.id as (typeof CORE_LANGUAGE_IDS)[number]))
  .sort((left, right) =>
    (coreOrder.get(left.id as (typeof CORE_LANGUAGE_IDS)[number]) ?? Number.MAX_SAFE_INTEGER) -
    (coreOrder.get(right.id as (typeof CORE_LANGUAGE_IDS)[number]) ?? Number.MAX_SAFE_INTEGER)
  )
  .map((language): ListedLanguage => {
    if (!isKnownLanguageId(language.id)) throw new Error(`unknown fixture language: ${language.id}`)
    return {
      id: language.id,
      labelJa: language.label_ja,
      endonym: language.endonym,
      searchAliases: language.search_aliases,
      regionTags: language.region_tags,
      status: 'listed'
    }
  })

const capabilities: AvailableCapability[] = []
for (const source of availableIds) {
  for (const target of availableIds) {
    if (source === target) continue
    for (const mode of ['listen', 'consecutive', 'simultaneous'] as const) {
      for (const path of ['local', 'relay'] as const) {
        capabilities.push({
          id: `${source}:${target}:${mode}:${path}`,
          source,
          target,
          mode,
          path,
          providerSnapshot: 'fixture-provider-v1',
          evidenceId: 'fixture-evidence',
          status: source === 'ja' || target === 'ja' ? 'business_verified' : 'release_available'
        })
      }
    }
  }
}

export const catalogFixture: LanguageCatalog = {
  identity: {
    catalogRevision: 'fixture-2026-08-21',
    catalogManifestSha256: 'a'.repeat(64)
  },
  listed,
  tombstones: [],
  capabilities
}
