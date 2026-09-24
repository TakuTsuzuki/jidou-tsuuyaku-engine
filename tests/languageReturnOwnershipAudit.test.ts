import { expect, it, vi } from 'vitest'
import { LanguageController } from '../src/main/language/LanguageController'
import { LanguageRuntimeCoordinator } from '../src/main/language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'
import { createApplicationSelection } from '../src/shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'

it.each([
  ['local', 'committed'], ['relay', 'committed'],
  ['local', 'starting'], ['relay', 'starting']
] as const)('LF-16 %s / %s applies the latest saved pair through the shared boundary', async (path, phase) => {
  const owner = new LanguageController({ write: async () => {} }, catalogFixture)
  const selection = createApplicationSelection(
    { myLanguage: 'ja', meetingLanguage: 'en' },
    path === 'local' ? 'consecutive' : 'simultaneous',
    path,
    { local: path === 'local', cloud: path === 'relay' ? 'relay' : false },
    catalogFixture
  )
  let activePair = 'en'
  const appliedPairs: string[] = []
  if (phase === 'committed') owner.setCommittedForPhaseBoundary(selection, 1)
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const runtime = new LanguageRuntimeCoordinator(owner, {
    select: () => selection,
    prepareLocal: async next => ({
      publish: async () => {
        activePair = next.pair.meetingLanguage
        appliedPairs.push(activePair)
      },
      close: async () => {}
    }),
    boundary: new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'recording',
      waitUntilIdle: () => wait,
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: async () => {},
      applySelection: async epoch => {
        const pending = owner.snapshot.pending
        // Same publication rule as AudioRuntime.bootLanguageRuntime: cloud-only
        // selections apply the pending pair at this phrase boundary.
        if (pending?.activeEpoch === epoch && pending.applications.local.kind === 'not_required') {
          activePair = pending.pair.meetingLanguage
          appliedPairs.push(activePair)
        }
      },
      liveIntent: () => ({ stillOn: () => true }), resumeLive: async () => {}
    }),
    setCloudAttempt: async () => true,
    log: () => {},
    publish: () => {}
  })
  const obsoletePair = phase === 'committed' ? 'ko' : 'en'
  const latestPair = phase === 'committed' ? 'en' : 'zh-Hans'
  const away = phase === 'committed'
    ? runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: obsoletePair }, 2)
    : runtime.changeSelection({ expectedSnapshotRevision: owner.snapshot.snapshotRevision, selection })
  expect(owner.snapshot.pending?.pair.meetingLanguage).toBe(obsoletePair)
  const newest = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: latestPair }, 3)
  release()
  await Promise.all([away, newest])
  expect(appliedPairs).not.toContain(obsoletePair)
  if (path === 'relay') expect(runtime.cloudReady(owner.snapshot.pending!.activeEpoch)).toBe(true)
  expect(owner.snapshot.committed?.pair.meetingLanguage).toBe(latestPair)
  expect({ activePair, pending: owner.snapshot.pending, phase: owner.snapshot.phase }).toEqual({
    activePair: latestPair, pending: null, phase: 'stable'
  })
})
