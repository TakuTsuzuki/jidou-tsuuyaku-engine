import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CORE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { isKnownLanguageId } from '../../src/shared/languageProfile'
import type {
  AvailableCapability,
  LanguageCatalog,
  ListedLanguage
} from '../../src/shared/languageProfile'

type SeedLanguage = {
  id: string
  label_ja: string
  endonym: string
  search_aliases: string[]
  region_tags: string[]
}

const seedPath = [
  join(process.cwd(), '../docs/contracts/language-target-catalog.seed.json'),
  join(process.cwd(), '../../../docs/contracts/language-target-catalog.seed.json')
].find(existsSync)

if (!seedPath) throw new Error('language target catalog seed not found from engine checkout or repo-local worktree')

const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as { languages: SeedLanguage[] }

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
