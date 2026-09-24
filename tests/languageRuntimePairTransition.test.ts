import { describe, expect, it, vi } from 'vitest'
import { LanguageController } from '../src/main/language/LanguageController'
import { LanguageRuntimeCoordinator } from '../src/main/language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'
import { createApplicationSelection } from '../src/shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'

function controller(): LanguageController {
  return new LanguageController({ write: vi.fn(async () => undefined) }, catalogFixture)
}

function selection(target: 'en' | 'ko' | 'zh-Hans') {
  return createApplicationSelection(
    { myLanguage: 'ja', meetingLanguage: target },
    'listen',
    'relay',
    { local: true, cloud: 'relay' },
    catalogFixture
  )
}

function listenOnlyRuntime(
  owner: LanguageController,
  options: {
    readonly isRunning: () => boolean
    readonly applyPair: (pair: { readonly myLanguage: string; readonly meetingLanguage: string | null }) => Promise<void>
  }
): LanguageRuntimeCoordinator {
  return new LanguageRuntimeCoordinator(owner, {
    select: () => { throw new Error('listen_only_must_not_select_translation_capability') },
    prepareLocal: async () => { throw new Error('listen_only_must_not_prepare_translation_capability') },
    boundary: new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'idle',
      waitUntilIdle: vi.fn(async () => undefined),
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: vi.fn(async () => undefined),
      applySelection: vi.fn(async () => undefined),
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
    }),
    setCloudAttempt: vi.fn(async () => true),
    log: vi.fn(),
    publish: vi.fn(),
    listen: options
  })
}

describe('S11-1/S11-2 listen-only saved pair transition', () => {
  it('applies a saved pair to an active Listen session without reserving an interpretation epoch', async () => {
    const owner = controller()
    const applied: Array<{ readonly myLanguage: string; readonly meetingLanguage: string | null }> = []
    const runtime = listenOnlyRuntime(owner, {
      isRunning: () => true,
      applyPair: async (pair) => { applied.push(pair) }
    })

    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 2)

    expect(applied).toEqual([{ myLanguage: 'ja', meetingLanguage: 'ko' }])
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 0 })
  })

  it('applies a pair containing zh-Hans to an active Listen-only session', async () => {
    const owner = controller()
    let applied: { readonly myLanguage: string; readonly meetingLanguage: string | null } | null = null
    const runtime = listenOnlyRuntime(owner, {
      isRunning: () => true,
      applyPair: async (pair) => { applied = pair }
    })

    await runtime.changeSavedPair({ myLanguage: 'ko', meetingLanguage: 'zh-Hans' }, 2)

    expect(applied).toEqual({ myLanguage: 'ko', meetingLanguage: 'zh-Hans' })
  })

  it('leaves a stopped Listen runtime untouched so the next start consumes the saved snapshot', async () => {
    const owner = controller()
    const applyPair = vi.fn(async () => undefined)
    const runtime = listenOnlyRuntime(owner, { isRunning: () => false, applyPair })

    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 2)

    expect(applyPair).not.toHaveBeenCalled()
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 0 })
  })

  it('keeps the last saved pair when active Listen-only updates finish out of order', async () => {
    const owner = controller()
    let releaseFirst: (() => void) | undefined
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve })
    let activePair: { myLanguage: string; meetingLanguage: string | null } = { myLanguage: 'ja', meetingLanguage: 'en' }
    const runtime = listenOnlyRuntime(owner, {
      isRunning: () => true,
      applyPair: async (pair) => {
        activePair = pair
        if (pair.meetingLanguage === 'ko') await firstBlocked
      }
    })

    const first = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 2)
    await vi.waitFor(() => expect(activePair.meetingLanguage).toBe('ko'))
    const last = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, 3)
    await last
    releaseFirst?.()
    await first

    expect(activePair).toEqual({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' })
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 0 })
  })

  it.each([
    ['same-language', { myLanguage: 'ja' as const, meetingLanguage: 'ja' as const }],
    ['missing-other', { myLanguage: 'ja' as const, meetingLanguage: null }]
  ])('applies %s as an exact Listen pair and deactivates the old translation runtime', async (_label, pair) => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(selection('en'), 1)
    const applyPair = vi.fn(async () => undefined)
    const setCloudAttempt = vi.fn(async () => true)
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('directionless_pair_must_not_select_translation_capability') },
      prepareLocal: async () => { throw new Error('directionless_pair_must_not_prepare_translation_capability') },
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle',
        waitUntilIdle: vi.fn(async () => undefined),
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection: vi.fn(async () => undefined),
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt,
      log: vi.fn(),
      publish: vi.fn(),
      listen: { isRunning: () => true, applyPair }
    })

    await runtime.changeSavedPair(pair, 2)

    expect(applyPair).toHaveBeenCalledWith(pair)
    expect(setCloudAttempt).toHaveBeenCalledWith(null)
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 1 })
  })

  it('does not let delayed cleanup from an older same-language save overwrite a newer pair', async () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(selection('en'), 1)
    let releaseCleanup!: () => void
    const cleanupBlocked = new Promise<void>((resolve) => { releaseCleanup = resolve })
    const applied: Array<{ readonly myLanguage: string; readonly meetingLanguage: string | null }> = []
    let cloud = owner.currentCloudAttempt()
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('listen_only_must_not_select_translation_capability') },
      prepareLocal: async (next) => ({
        publish: async () => { applied.push(next.pair) },
        close: async () => undefined
      }),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle',
        waitUntilIdle: vi.fn(async () => undefined),
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection: vi.fn(async () => undefined),
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: vi.fn(async (attempt) => {
        cloud = attempt
        if (attempt === null) await cleanupBlocked
        return attempt !== null
      }),
      log: vi.fn(),
      publish: vi.fn(),
      listen: {
        isRunning: () => true,
        applyPair: async (pair) => { applied.push(pair) }
      }
    })

    const stale = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ja' }, 2)
    const newest = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 3)
    await newest
    releaseCleanup()
    await stale

    expect(applied).toEqual([{ myLanguage: 'ja', meetingLanguage: 'ko' }])
    expect(cloud?.pair).toEqual({ myLanguage: 'ja', meetingLanguage: 'ko' })
  })

  it('invalidates an older different-language boundary when a newer same-language pair arrives', async () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(selection('en'), 1)
    let releaseBoundary!: () => void
    const boundaryBlocked = new Promise<void>((resolve) => { releaseBoundary = resolve })
    const applySelection = vi.fn(async () => undefined)
    const applyPair = vi.fn(async () => undefined)
    const prepareLocal = vi.fn(async () => ({
      publish: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined)
    }))
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('saved_pair_uses_committed_runtime_shape') },
      prepareLocal,
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'recording',
        waitUntilIdle: () => boundaryBlocked,
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection,
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: vi.fn(async () => true),
      log: vi.fn(),
      publish: vi.fn(),
      listen: { isRunning: () => true, applyPair }
    })

    const stale = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 2)
    await vi.waitFor(() => expect(owner.snapshot.pending?.pair.meetingLanguage).toBe('ko'))
    const newest = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ja' }, 3)
    releaseBoundary()
    await Promise.all([newest, stale])

    expect(applyPair).toHaveBeenCalledOnce()
    expect(applyPair).toHaveBeenCalledWith({ myLanguage: 'ja', meetingLanguage: 'ja' })
    expect(applySelection).not.toHaveBeenCalled()
    expect(prepareLocal).not.toHaveBeenCalled()
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null })
  })

  it('stops live/relay translation for same-language, then rebuilds the exact simultaneous relay shape', async () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'simultaneous',
      'relay',
      { local: false, cloud: 'relay' },
      catalogFixture
    ), 1)
    let phase: 'live' | 'idle' = 'live'
    const effects: string[] = []
    const listenPairs: Array<{ readonly myLanguage: string; readonly meetingLanguage: string | null }> = []
    let cloud = owner.currentCloudAttempt()
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('saved_pair_rebuilds_from_controller_basis') },
      prepareLocal: async () => { throw new Error('simultaneous_relay_must_not_prepare_local') },
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => phase,
        waitUntilIdle: vi.fn(async () => undefined),
        stopLiveInput: vi.fn(() => { effects.push('live:stop-input') }),
        cancelUnsentLive: vi.fn(() => { effects.push('live:cancel-unsent') }),
        drainCommittedLive: vi.fn(async () => { effects.push('live:drain'); phase = 'idle' }),
        applySelection: vi.fn(async (epoch) => {
          effects.push(`selection:${epoch}`)
          const pending = owner.snapshot.pending
          if (pending && pending.activeEpoch === epoch) listenPairs.push(pending.pair)
        }),
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => { effects.push('live:resume') })
      }),
      setCloudAttempt: vi.fn(async (attempt) => {
        // Commercial relay owner publishes the logical attempt synchronously,
        // then may await old-session teardown. The newer call must remain LWW.
        cloud = attempt
        effects.push(`relay:${attempt?.pair.meetingLanguage ?? 'off'}`)
        return attempt !== null
      }),
      log: vi.fn(),
      publish: vi.fn(),
      listen: {
        isRunning: () => true,
        applyPair: async (pair) => { listenPairs.push(pair) }
      }
    })

    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ja' }, 2)

    expect(listenPairs).toEqual([{ myLanguage: 'ja', meetingLanguage: 'ja' }])
    expect(effects).toEqual([
      'live:stop-input', 'live:cancel-unsent', 'live:drain', 'relay:off'
    ])
    expect(cloud).toBeNull()
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 1 })

    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 3)

    expect(effects).toEqual([
      'live:stop-input', 'live:cancel-unsent', 'live:drain', 'relay:off',
      'selection:2', 'relay:ko'
    ])
    expect(cloud?.pair).toEqual({ myLanguage: 'ja', meetingLanguage: 'ko' })
    expect(owner.snapshot.pending).toMatchObject({
      activeEpoch: 2,
      mode: 'simultaneous',
      displayPath: 'relay',
      pair: { myLanguage: 'ja', meetingLanguage: 'ko' },
      applications: {
        local: { kind: 'not_required' },
        cloud: { kind: 'required', path: 'relay' }
      }
    })
    expect(runtime.cloudReady(2)).toBe(true)
    expect(owner.snapshot.committed?.pair).toEqual({ myLanguage: 'ja', meetingLanguage: 'ko' })
    expect(listenPairs).toEqual([
      { myLanguage: 'ja', meetingLanguage: 'ja' },
      { myLanguage: 'ja', meetingLanguage: 'ko' }
    ])
  })

  it('rebuilds a suspended consecutive local application without inventing a cloud path', async () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'consecutive',
      'local',
      { local: true, cloud: false },
      catalogFixture
    ), 1)
    const localPublished: string[] = []
    const cloudAttempts: Array<string | null> = []
    const listenPairs: Array<{ readonly myLanguage: string; readonly meetingLanguage: string | null }> = []
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('saved_pair_rebuilds_from_controller_basis') },
      prepareLocal: async (next) => ({
        publish: async () => {
          localPublished.push(next.pair.meetingLanguage)
          listenPairs.push(next.pair)
        },
        close: async () => undefined
      }),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle',
        waitUntilIdle: vi.fn(async () => undefined),
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection: vi.fn(async () => undefined),
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: vi.fn(async (attempt) => {
        cloudAttempts.push(attempt?.pair.meetingLanguage ?? null)
        return false
      }),
      log: vi.fn(),
      publish: vi.fn(),
      listen: {
        isRunning: () => true,
        applyPair: async (pair) => { listenPairs.push(pair) }
      }
    })

    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ja' }, 2)
    await runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 3)

    expect(localPublished).toEqual(['ko'])
    expect(cloudAttempts).toEqual([null, null])
    expect(listenPairs).toEqual([
      { myLanguage: 'ja', meetingLanguage: 'ja' },
      { myLanguage: 'ja', meetingLanguage: 'ko' }
    ])
    expect(owner.snapshot).toMatchObject({
      committed: {
        activeEpoch: 2,
        mode: 'consecutive',
        displayPath: 'local',
        pair: { myLanguage: 'ja', meetingLanguage: 'ko' },
        applications: {
          local: { kind: 'required' },
          cloud: { kind: 'not_required' }
        }
      },
      pending: null
    })
  })
})

describe('Language Settings V2 Phase 6 / LF-16 runtime pair transition', () => {
  it('keeps an idle runtime untouched so the saved pair is used only by the next feature start', () => {
    const owner = controller()
    expect(owner.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'ko' },
      2
    )).toBeNull()
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, epochCounter: 0 })
  })

  it('reserves one complete pair with an internal epoch and rejects an older preferences revision', () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(selection('en'), 1)

    expect(owner.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      1
    )).toBeNull()
    expect(owner.snapshot).toMatchObject({ committed: { activeEpoch: 1 }, pending: null, epochCounter: 1 })

    const generation = owner.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'ko' },
      2
    )
    expect(generation).toEqual(expect.any(Number))
    expect(owner.snapshot).toMatchObject({
      committed: { activeEpoch: 1, pair: { myLanguage: 'ja', meetingLanguage: 'en' } },
      pending: { activeEpoch: 2, pair: { myLanguage: 'ja', meetingLanguage: 'ko' }, mode: 'listen' }
    })
    expect(owner.snapshot.pending?.catalog).toEqual(catalogFixture.identity)
    expect(owner.snapshot.pending?.applications).toEqual(selection('ko').applications)
    expect(owner.snapshot.pending?.pair.myLanguage).not.toBe(owner.snapshot.pending?.pair.meetingLanguage)

    expect(() => owner.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'zh-Hans' },
      2
    )).toThrow('stale_preferences_revision')
    expect(() => owner.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'zh-Hans' },
      1
    )).toThrow('stale_preferences_revision')
    expect(owner.snapshot.pending?.pair.meetingLanguage).toBe('ko')
  })

  it('keeps the old pair through an active phrase boundary and applies only the newest saved pair', async () => {
    const owner = controller()
    owner.setCommittedForPhaseBoundary(selection('en'), 1)
    let releaseBoundary: (() => void) | undefined
    const boundaryWait = new Promise<void>((resolve) => { releaseBoundary = resolve })
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'recording',
      waitUntilIdle: () => boundaryWait,
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: vi.fn(async () => undefined),
      applySelection: vi.fn(async () => undefined),
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
    })
    const published: string[] = []
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('legacy_select_must_not_drive_lf16') },
      prepareLocal: async (next) => ({
        publish: async () => { published.push(next.pair.meetingLanguage) },
        close: async () => undefined
      }),
      boundary,
      setCloudAttempt: vi.fn(async () => true),
      log: vi.fn(),
      publish: vi.fn()
    })

    const ko = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'ko' }, 2)
    await vi.waitFor(() => expect(releaseBoundary).not.toBeNull())
    const zh = runtime.changeSavedPair({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, 3)
    expect(owner.snapshot.committed?.pair.meetingLanguage).toBe('en')
    releaseBoundary?.()
    await Promise.all([ko, zh])

    expect(published).toEqual(['zh-Hans'])
    expect(owner.snapshot.pending).toMatchObject({
      activeEpoch: 3,
      pair: { myLanguage: 'ja', meetingLanguage: 'zh-Hans' }
    })
    expect(owner.markLocalApplied(1)).toBe(false)
  })
})
