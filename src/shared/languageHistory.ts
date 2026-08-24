import type { EpochPair, LanguagePair } from './languageProfile'
import type { MeetingMeta, SegmentEvent } from './meetingLog'

export type LanguageChangeStage =
  | 'requested'
  | 'local_applied'
  | 'cloud_applied'
  | 'degraded'
  | 'superseded'
  | 'failed'

export type LanguageChangeReason =
  | 'local_prepare_failed'
  | 'cloud_retrying'
  | 'cloud_terminal'
  | 'newer_epoch'

export type CapabilitySelectionFact = Omit<EpochPair, 'activeEpoch'>

export interface LanguagePairChangedV2 {
  readonly event: 'language_pair_changed'
  readonly eventVersion: 2
  readonly activeEpoch: number
  readonly stage: LanguageChangeStage
  readonly from: LanguagePair
  readonly to: LanguagePair
  readonly fromSelection: CapabilitySelectionFact
  readonly toSelection: CapabilitySelectionFact
  readonly cloudPath: 'none' | 'direct' | 'relay'
  readonly reason?: LanguageChangeReason
}

export function selectionFact(selection: EpochPair): CapabilitySelectionFact {
  const { activeEpoch: _activeEpoch, ...fact } = selection
  return fact
}

export function buildLanguagePairChangedMeta(input: {
  readonly activeEpoch: number
  readonly stage: LanguageChangeStage
  readonly from: EpochPair
  readonly to: EpochPair
  readonly reason?: LanguageChangeReason
}): LanguagePairChangedV2 {
  if (!Number.isSafeInteger(input.activeEpoch) || input.activeEpoch < 2) {
    throw new Error('invalid_active_epoch')
  }
  return {
    event: 'language_pair_changed',
    eventVersion: 2,
    activeEpoch: input.activeEpoch,
    stage: input.stage,
    from: input.from.pair,
    to: input.to.pair,
    fromSelection: selectionFact(input.from),
    toSelection: selectionFact(input.to),
    cloudPath:
      input.to.applications.cloud.kind === 'required' ? input.to.applications.cloud.path : 'none',
    ...(input.reason ? { reason: input.reason } : {})
  }
}

export type BaselineValidation =
  | { readonly kind: 'valid'; readonly selection: EpochPair }
  | { readonly kind: 'legacy'; readonly pair: LanguagePair }
  | { readonly kind: 'corrupt_baseline'; readonly raw: unknown }
  | { readonly kind: 'unsupported_baseline_version'; readonly raw: unknown }
  | { readonly kind: 'catalog_update_required'; readonly raw: unknown }
  | { readonly kind: 'catalog_policy_blocked'; readonly raw: unknown }

export type SelectionArtifactDisposition =
  | 'valid'
  | 'corrupt'
  | 'unknown_catalog'
  | 'policy_blocked'

export interface BaselineValidator {
  /** current/accepted immutable artifactによるID整合とcurrent policyを同時に検査する。 */
  validate(selection: EpochPair): SelectionArtifactDisposition
}

function isPair(value: unknown): value is LanguagePair {
  if (!value || typeof value !== 'object') return false
  const pair = value as Partial<LanguagePair>
  return typeof pair.myLanguage === 'string' && typeof pair.meetingLanguage === 'string' && pair.myLanguage !== pair.meetingLanguage
}

function isSelectionFact(value: unknown): value is CapabilitySelectionFact {
  if (!value || typeof value !== 'object') return false
  const fact = value as Partial<CapabilitySelectionFact>
  const apps = fact.applications as EpochPair['applications'] | undefined
  const identity = fact.catalog as EpochPair['catalog'] | undefined
  const local = apps?.local
  const cloud = apps?.cloud
  const idsOk = (application: typeof local | typeof cloud): boolean =>
    application?.kind === 'not_required' ||
    (application?.kind === 'required' &&
      Array.isArray(application.directionalCapabilityIds) &&
      application.directionalCapabilityIds.length === 2 &&
      application.directionalCapabilityIds.every((id) => typeof id === 'string' && id.length > 0))
  return (
    !!identity &&
    typeof identity.catalogRevision === 'string' &&
    typeof identity.catalogManifestSha256 === 'string' &&
    isPair(fact.pair) &&
    (fact.mode === 'listen' || fact.mode === 'consecutive' || fact.mode === 'simultaneous') &&
    (fact.displayPath === 'local' || fact.displayPath === 'direct' || fact.displayPath === 'relay') &&
    !!apps &&
    idsOk(local) &&
    idsOk(cloud) &&
    (cloud?.kind !== 'required' || cloud.path === 'direct' || cloud.path === 'relay')
  )
}

function isEpochPair(value: unknown): value is EpochPair {
  if (!isSelectionFact(value)) return false
  return Number.isSafeInteger((value as EpochPair).activeEpoch) && (value as EpochPair).activeEpoch > 0
}

export function decodeInitialCapabilitySelection(
  meta: MeetingMeta,
  validator?: BaselineValidator
): BaselineValidation {
  if (!Object.prototype.hasOwnProperty.call(meta, 'initialCapabilitySelectionV2')) {
    return {
      kind: 'legacy',
      pair: { myLanguage: meta.myLang as LanguagePair['myLanguage'], meetingLanguage: meta.meetingLang as LanguagePair['meetingLanguage'] }
    }
  }
  const raw = meta.initialCapabilitySelectionV2 as unknown
  if (!raw || typeof raw !== 'object') return { kind: 'corrupt_baseline', raw }
  const baseline = raw as { eventVersion?: unknown; initialSelection?: unknown }
  if (baseline.eventVersion !== 2) {
    return typeof baseline.eventVersion === 'number' && baseline.eventVersion > 2
      ? { kind: 'unsupported_baseline_version', raw }
      : { kind: 'corrupt_baseline', raw }
  }
  if (!isEpochPair(baseline.initialSelection) || baseline.initialSelection.activeEpoch !== 1) {
    return { kind: 'corrupt_baseline', raw }
  }
  const disposition = validator?.validate(baseline.initialSelection) ?? 'valid'
  if (disposition === 'unknown_catalog') return { kind: 'catalog_update_required', raw }
  if (disposition === 'policy_blocked') return { kind: 'catalog_policy_blocked', raw }
  if (disposition === 'corrupt') return { kind: 'corrupt_baseline', raw }
  return { kind: 'valid', selection: baseline.initialSelection }
}

export interface FoldedLanguageCapabilityHistory {
  readonly committed: EpochPair | null
  readonly nextActiveEpoch: number
  readonly changes: readonly LanguagePairChangedV2[]
  readonly legacyPairs: readonly { readonly activeEpoch: number; readonly from: LanguagePair; readonly to: LanguagePair }[]
  readonly corrupt: readonly unknown[]
  readonly unsupported: readonly unknown[]
}

const stageSet = new Set<LanguageChangeStage>([
  'requested',
  'local_applied',
  'cloud_applied',
  'degraded',
  'superseded',
  'failed'
])

function parseV2(meta: Record<string, unknown>): LanguagePairChangedV2 | null {
  if (
    meta.event !== 'language_pair_changed' ||
    meta.eventVersion !== 2 ||
    !Number.isSafeInteger(meta.activeEpoch) ||
    (meta.activeEpoch as number) < 2 ||
    typeof meta.stage !== 'string' ||
    !stageSet.has(meta.stage as LanguageChangeStage) ||
    !isPair(meta.from) ||
    !isPair(meta.to) ||
    !isSelectionFact(meta.fromSelection) ||
    !isSelectionFact(meta.toSelection) ||
    !['none', 'direct', 'relay'].includes(String(meta.cloudPath))
  ) return null
  return meta as unknown as LanguagePairChangedV2
}

/**
 * requested/degraded/failed/supersededはepochを予約するがcommittedを進めない。
 * local-onlyはlocal_applied、cloud requiredはcloud_appliedでのみselectionをcommitする。
 */
export function foldLanguageCapabilityHistory(
  baseline: BaselineValidation,
  events: readonly SegmentEvent[]
): FoldedLanguageCapabilityHistory {
  let committed = baseline.kind === 'valid' ? baseline.selection : null
  let maxEpoch = 1
  const changes: LanguagePairChangedV2[] = []
  const legacyPairs: Array<{ activeEpoch: number; from: LanguagePair; to: LanguagePair }> = []
  const corrupt: unknown[] = []
  const unsupported: unknown[] = []
  let v2Seen = false
  for (const event of events) {
    if (event.kind !== 'meta' || event.meta.event !== 'language_pair_changed') continue
    const meta = event.meta
    const epoch = Number(meta.activeEpoch)
    if (Number.isSafeInteger(epoch) && epoch > 0) maxEpoch = Math.max(maxEpoch, epoch)
    if (meta.eventVersion === undefined) {
      if (isPair(meta.from) && isPair(meta.to) && Number.isSafeInteger(epoch) && epoch > 0) {
        legacyPairs.push({ activeEpoch: epoch, from: meta.from, to: meta.to })
      } else corrupt.push(meta)
      continue
    }
    if (typeof meta.eventVersion === 'number' && meta.eventVersion > 2) {
      unsupported.push(meta)
      continue
    }
    const parsed = parseV2(meta)
    if (!parsed) {
      corrupt.push(meta)
      continue
    }
    v2Seen = true
    changes.push(parsed)
    if (parsed.stage === 'local_applied' && parsed.toSelection.applications.cloud.kind === 'not_required') {
      committed = { activeEpoch: parsed.activeEpoch, ...parsed.toSelection }
    }
    if (parsed.stage === 'cloud_applied') {
      committed = { activeEpoch: parsed.activeEpoch, ...parsed.toSelection }
    }
  }
  // baseline無しでv2 selectionが現れたlogは開始選択を検証できないため適用しない。
  if (baseline.kind === 'legacy' && v2Seen) {
    committed = null
    corrupt.push({ reason: 'v2_without_baseline' })
  }
  return { committed, nextActiveEpoch: maxEpoch + 1, changes, legacyPairs, corrupt, unsupported }
}
