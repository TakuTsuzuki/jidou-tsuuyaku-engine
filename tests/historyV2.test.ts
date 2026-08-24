import { describe, expect, it } from 'vitest'
import {
  buildLanguagePairChangedMeta,
  decodeInitialCapabilitySelection,
  foldLanguageCapabilityHistory
} from '@shared/languageHistory'
import { createApplicationSelection, type EpochPair } from '@shared/languageProfile'
import type { MeetingMeta, SegmentEvent } from '@shared/meetingLog'
import { catalogFixture } from './fixtures/languageCatalog'

const epoch = (
  meetingLanguage: 'en' | 'ko' | 'zh-Hans',
  activeEpoch: number,
  mode: 'listen' | 'consecutive' | 'simultaneous' = 'listen',
  cloud: 'relay' | false = 'relay'
): EpochPair => ({
  ...createApplicationSelection(
    { myLanguage: 'ja', meetingLanguage },
    mode,
    cloud ? 'relay' : 'local',
    { local: true, cloud },
    catalogFixture
  ),
  activeEpoch
})

const meetingMeta = (initialSelection?: EpochPair): MeetingMeta => ({
  formatVersion: 1,
  meetingId: 'm1',
  stamp: 's1',
  t0WallMs: 1,
  myLang: 'ja',
  meetingLang: 'en',
  ...(initialSelection
    ? { initialCapabilitySelectionV2: { eventVersion: 2, initialSelection } }
    : {})
})

const event = (seq: number, meta: Record<string, unknown>): SegmentEvent => ({
  v: 1,
  seq,
  at: seq * 10,
  kind: 'meta',
  meta
})

describe('S11-8 capability history v2', () => {
  it('validates the durable e1 baseline and rejects partial/future/wrong-epoch values without fallback', () => {
    const e1 = epoch('en', 1)
    expect(decodeInitialCapabilitySelection(meetingMeta(e1))).toEqual({ kind: 'valid', selection: e1 })
    expect(decodeInitialCapabilitySelection({
      ...meetingMeta(),
      initialCapabilitySelectionV2: { eventVersion: 2, initialSelection: { ...e1, activeEpoch: 2 } }
    })).toMatchObject({ kind: 'corrupt_baseline' })
    expect(decodeInitialCapabilitySelection({
      ...meetingMeta(),
      initialCapabilitySelectionV2: { eventVersion: 3, initialSelection: e1 } as never
    })).toMatchObject({ kind: 'unsupported_baseline_version' })
    expect(decodeInitialCapabilitySelection({
      ...meetingMeta(),
      initialCapabilitySelectionV2: { eventVersion: 2 } as never
    })).toMatchObject({ kind: 'corrupt_baseline' })
  })

  it('distinguishes immutable artifact mismatch, unknown catalog, and current policy deny', () => {
    const meta = meetingMeta(epoch('en', 1))
    expect(decodeInitialCapabilitySelection(meta, { validate: () => 'corrupt' })).toMatchObject({ kind: 'corrupt_baseline' })
    expect(decodeInitialCapabilitySelection(meta, { validate: () => 'unknown_catalog' })).toMatchObject({ kind: 'catalog_update_required' })
    expect(decodeInitialCapabilitySelection(meta, { validate: () => 'policy_blocked' })).toMatchObject({ kind: 'catalog_policy_blocked' })
  })

  it('requested-only/mode-only does not advance committed, but reserves every stage epoch for max+1 recovery', () => {
    const e1 = epoch('en', 1)
    const e2 = epoch('en', 2, 'consecutive')
    const e3 = epoch('ko', 3)
    const e4 = epoch('zh-Hans', 4)
    const events = [
      event(1, buildLanguagePairChangedMeta({ activeEpoch: 2, stage: 'requested', from: e1, to: e2 })),
      event(2, buildLanguagePairChangedMeta({ activeEpoch: 3, stage: 'failed', from: e1, to: e3, reason: 'local_prepare_failed' })),
      event(3, buildLanguagePairChangedMeta({ activeEpoch: 4, stage: 'superseded', from: e1, to: e4, reason: 'newer_epoch' }))
    ]
    const folded = foldLanguageCapabilityHistory(decodeInitialCapabilitySelection(meetingMeta(e1)), events)
    expect(folded.committed).toEqual(e1)
    expect(folded.nextActiveEpoch).toBe(5)
    expect(folded.changes.map((change) => change.stage)).toEqual(['requested', 'failed', 'superseded'])
    expect(folded.changes[0]?.from).toEqual(folded.changes[0]?.to)
    expect(folded.changes[0]?.fromSelection.mode).toBe('listen')
    expect(folded.changes[0]?.toSelection.mode).toBe('consecutive')
  })

  it('commits local-only on local_applied and cloud selection only on cloud_applied', () => {
    const e1 = epoch('en', 1)
    const local = epoch('ko', 2, 'listen', false)
    const cloud = epoch('zh-Hans', 3)
    const events = [
      event(1, buildLanguagePairChangedMeta({ activeEpoch: 2, stage: 'requested', from: e1, to: local })),
      event(2, buildLanguagePairChangedMeta({ activeEpoch: 2, stage: 'local_applied', from: e1, to: local })),
      event(3, buildLanguagePairChangedMeta({ activeEpoch: 3, stage: 'requested', from: local, to: cloud })),
      event(4, buildLanguagePairChangedMeta({ activeEpoch: 3, stage: 'local_applied', from: local, to: cloud })),
      event(5, buildLanguagePairChangedMeta({ activeEpoch: 3, stage: 'degraded', from: local, to: cloud, reason: 'cloud_retrying' }))
    ]
    const beforeReady = foldLanguageCapabilityHistory(decodeInitialCapabilitySelection(meetingMeta(e1)), events)
    expect(beforeReady.committed).toEqual(local)
    const afterReady = foldLanguageCapabilityHistory(
      decodeInitialCapabilitySelection(meetingMeta(e1)),
      [...events, event(6, buildLanguagePairChangedMeta({ activeEpoch: 3, stage: 'cloud_applied', from: local, to: cloud }))]
    )
    expect(afterReady.committed).toEqual(cloud)
  })

  it('keeps v1 pair-only readable, preserves future/partial v2, and refuses v2 selection without a v2 baseline', () => {
    const legacy = decodeInitialCapabilitySelection(meetingMeta())
    const folded = foldLanguageCapabilityHistory(legacy, [
      event(1, { event: 'language_pair_changed', activeEpoch: 2, from: { myLanguage: 'ja', meetingLanguage: 'en' }, to: { myLanguage: 'ja', meetingLanguage: 'ko' } }),
      event(2, { event: 'language_pair_changed', eventVersion: 2, activeEpoch: 3, stage: 'requested' }),
      event(3, { event: 'language_pair_changed', eventVersion: 7, activeEpoch: 4, opaque: true }),
      event(4, buildLanguagePairChangedMeta({ activeEpoch: 5, stage: 'requested', from: epoch('en', 1), to: epoch('ko', 5) }))
    ])
    expect(folded.legacyPairs).toHaveLength(1)
    expect(folded.corrupt).toHaveLength(2)
    expect(folded.unsupported).toHaveLength(1)
    expect(folded.committed).toBeNull()
    expect(folded.nextActiveEpoch).toBe(6)
  })
})
