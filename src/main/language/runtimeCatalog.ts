import { isSelectableLanguageId } from '@shared/coreLanguages'
import { productionLanguageCatalog } from '../../shared/languageCatalog'
import {
  createApplicationSelection,
  isKnownLanguageId,
  type LanguageCatalog,
  type LanguageMode,
  type LanguagePair,
  type RunnableCapabilitySelection
} from '../../shared/languageProfile'
import { CORE_LANGUAGE_IDS } from '../../shared/coreLanguages'
import type { ProcessingMode } from '../../shared/types'

function parseFixture(raw: string): LanguageCatalog {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('language_fixture_invalid')
  }
  if (!value || typeof value !== 'object') throw new Error('language_fixture_invalid')
  const catalog = value as Partial<LanguageCatalog>
  if (
    !catalog.identity ||
    typeof catalog.identity.catalogRevision !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(catalog.identity.catalogManifestSha256) ||
    !Array.isArray(catalog.listed) ||
    catalog.listed.length !== CORE_LANGUAGE_IDS.length ||
    !Array.isArray(catalog.capabilities) ||
    !Array.isArray(catalog.tombstones)
  ) {
    throw new Error('language_fixture_invalid')
  }
  const ids = new Set<string>()
  for (const language of catalog.listed) {
    if (
      !isKnownLanguageId(language.id) ||
      ids.has(language.id) ||
      language.status !== 'listed' ||
      typeof language.labelJa !== 'string' ||
      typeof language.endonym !== 'string'
    ) {
      throw new Error('language_fixture_invalid')
    }
    ids.add(language.id)
  }
  for (const capability of catalog.capabilities) {
    if (
      !ids.has(capability.source) ||
      !ids.has(capability.target) ||
      !['listen', 'consecutive', 'simultaneous'].includes(capability.mode) ||
      !['local', 'direct', 'relay'].includes(capability.path) ||
      !['release_available', 'business_verified'].includes(capability.status)
    ) {
      throw new Error('language_fixture_invalid')
    }
  }
  return catalog as LanguageCatalog
}

/** Fail-closed gate for JIDO_LANGUAGE_FIXTURE. */
export function resolveLanguageCatalogForRuntime(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean
): LanguageCatalog {
  const fixture = env.JIDO_LANGUAGE_FIXTURE
  if (!fixture) return productionLanguageCatalog
  if (isPackaged || env.JIDO_E2E !== '1' || env.NODE_ENV !== 'test') {
    throw new Error('language_fixture_forbidden')
  }
  return parseFixture(fixture)
}

/**
 * 保存された処理モードと、pair/modeごとの実在capabilityから実行selectionを作る。
 * cloudを選んだだけでlocal laneまで必須にすると、同時通訳などcloud-onlyの
 * 正常な機能が `local_capability_unavailable` で開始不能になるため、hybrid →
 * cloud-only → local fallbackの順で、実在するapplicationだけを確定する。
 */
export function selectApplicationForProcessingMode(
  pair: LanguagePair,
  mode: LanguageMode,
  processingMode: ProcessingMode,
  cloudPath: false | 'direct' | 'relay',
  catalog: LanguageCatalog
): RunnableCapabilitySelection {
  if (!isSelectableLanguageId(pair.myLanguage) || !isSelectableLanguageId(pair.meetingLanguage)) {
    throw new Error('language_not_supported_in_current_release')
  }
  if (processingMode === 'local' || !cloudPath) {
    return createApplicationSelection(pair, mode, 'local', { local: true, cloud: false }, catalog)
  }

  try {
    return createApplicationSelection(
      pair,
      mode,
      cloudPath,
      { local: true, cloud: cloudPath },
      catalog
    )
  } catch (hybridError) {
    try {
      return createApplicationSelection(
        pair,
        mode,
        cloudPath,
        { local: false, cloud: cloudPath },
        catalog
      )
    } catch {
      try {
        return createApplicationSelection(
          pair,
          mode,
          'local',
          { local: true, cloud: false },
          catalog
        )
      } catch {
        throw hybridError
      }
    }
  }
}
