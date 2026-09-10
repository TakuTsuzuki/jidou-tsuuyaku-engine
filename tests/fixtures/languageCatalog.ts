import { CORE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { productionLanguageCatalog } from '../../src/shared/languageCatalog'
import type { AvailableCapability, LanguageCatalog } from '../../src/shared/languageProfile'

// Keep test capabilities synthetic; language labels come from the bundled
// catalog so Personal checks do not depend on a sibling private docs checkout.
const availableIds = new Set(CORE_LANGUAGE_IDS)
const listed = productionLanguageCatalog.listed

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
