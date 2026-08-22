import seed from '../../../docs/contracts/language-target-catalog.seed.json'
import { isKnownLanguageId } from '../../src/shared/languageProfile'
import type {
  AvailableCapability,
  LanguageCatalog,
  ListedLanguage
} from '../../src/shared/languageProfile'

const availableIds = new Set(['ja', 'en', 'zh-Hans', 'ko'])

const listed = seed.languages.map((language): ListedLanguage => {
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
