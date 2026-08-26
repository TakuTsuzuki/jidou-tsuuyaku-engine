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
    readonly applyPair: (pair: { readonly myLanguage: string; readonly meetingLanguage: string }) => Promise<void>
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
      resumeLive: vi.fn(async () => undefined)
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
    const applied: Array<{ readonly myLanguage: string; readonly meetingLanguage: string }> = []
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
    let applied: { readonly myLanguage: string; readonly meetingLanguage: string } | null = null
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
    let releaseFirst: (() => void) | null = null
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve })
    let activePair = { myLanguage: 'ja', meetingLanguage: 'en' }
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
    let releaseBoundary: (() => void) | null = null
    const boundaryWait = new Promise<void>((resolve) => { releaseBoundary = resolve })
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'recording',
      waitUntilIdle: () => boundaryWait,
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: vi.fn(async () => undefined),
      applySelection: vi.fn(async () => undefined),
      resumeLive: vi.fn(async () => undefined)
    })
    const published: string[] = []
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('legacy_select_must_not_drive_lf16') },
      prepareLocal: async (next) => ({
        publish: async () => published.push(next.pair.meetingLanguage),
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
