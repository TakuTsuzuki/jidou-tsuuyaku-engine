import {
  CATALOG_MANIFEST_SHA256,
  CATALOG_REVISION,
  LANGUAGE_CAPABILITIES
} from './generated/languageCapabilities'
import type {
  AvailableCapability,
  KnownLanguageId,
  LanguageCatalog,
  LanguageMode,
  LanguagePath,
  ListedLanguage
} from './languageProfile'

type GeneratedLanguage = {
  readonly id: KnownLanguageId
  readonly label_ja: string
  readonly endonym: string
  readonly search_aliases: readonly string[]
  readonly region_tags: readonly string[]
  readonly status: string
}

type GeneratedCapability = {
  readonly source: KnownLanguageId
  readonly target: KnownLanguageId
  readonly mode: LanguageMode
  readonly path: LanguagePath
  readonly provider_snapshot: { readonly id: string }
  readonly evidence: { readonly id: string }
  readonly status: string
}

const generatedLanguages = LANGUAGE_CAPABILITIES.languages as readonly GeneratedLanguage[]
const generatedCapabilities = LANGUAGE_CAPABILITIES.pair_capabilities as readonly GeneratedCapability[]

const listed: ListedLanguage[] = generatedLanguages
  .filter((language) => language.status === 'listed')
  .map((language) => ({
    id: language.id,
    labelJa: language.label_ja,
    endonym: language.endonym,
    searchAliases: language.search_aliases,
    regionTags: language.region_tags,
    status: 'listed'
  }))

const capabilities: AvailableCapability[] = generatedCapabilities
  .filter(
    (capability) =>
      capability.status === 'release_available' || capability.status === 'business_verified'
  )
  .map((capability) => ({
    id: `${capability.source}:${capability.target}:${capability.mode}:${capability.path}:${capability.provider_snapshot.id}`,
    source: capability.source,
    target: capability.target,
    mode: capability.mode,
    path: capability.path,
    providerSnapshot: capability.provider_snapshot.id,
    evidenceId: capability.evidence.id,
    status: capability.status as AvailableCapability['status']
  }))

/** The sole production adapter from T105 generated data into T104 consumers. */
export const productionLanguageCatalog: LanguageCatalog = Object.freeze({
  identity: {
    catalogRevision: CATALOG_REVISION,
    catalogManifestSha256: CATALOG_MANIFEST_SHA256
  },
  acceptedPredecessors: LANGUAGE_CAPABILITIES.accepted_predecessor_revisions.map((identity) => ({
    catalogRevision: identity.catalog_revision,
    catalogManifestSha256: identity.manifest_sha256
  })),
  listed,
  tombstones: [],
  capabilities
})
