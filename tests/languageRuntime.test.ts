import { describe, expect, it, vi } from 'vitest'
import { LanguageController } from '../src/main/language/LanguageController'
import { LanguageRuntimeCoordinator } from '../src/main/language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'
import { createApplicationSelection, type LanguageProfileV1 } from '@shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'

const profile: LanguageProfileV1 = {
  schemaVersion: 1,
  catalogRevision: catalogFixture.identity.catalogRevision,
  catalogManifestSha256: catalogFixture.identity.catalogManifestSha256,
  status: 'complete',
  primaryLanguage: 'ja',
  enabledLanguages: ['ja', 'en', 'zh-Hans', 'ko'],
  defaultMeetingLanguage: 'en',
  preferredMode: 'listen'
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const controller = (): LanguageController => {
  const value = new LanguageController({ write: vi.fn(async () => undefined) }, catalogFixture)
  value.finishHydration({ kind: 'ready', profile })
  return value
}

describe('T104 Phase D main-owned runtime transaction', () => {
  it('publishes a cloud-only pair exactly once at the safe boundary before provider start', async () => {
    const owner = controller()
    const calls: string[] = []
    const prepareLocal = vi.fn()
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(
        pair,
        mode,
        'relay',
        { local: false, cloud: 'relay' },
        catalogFixture
      ),
      prepareLocal,
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle',
        waitUntilIdle: async () => undefined,
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined,
        applySelection: async () => { calls.push('audio-runtime') },
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: async () => { calls.push('provider'); return true },
      log: vi.fn(),
      publish: vi.fn()
    })
    await runtime.change({
      expectedSnapshotRevision: 0,
      pair: { myLanguage: 'ja', meetingLanguage: 'en' },
      mode: 'simultaneous'
    })
    expect(calls).toEqual(['audio-runtime', 'provider'])
    expect(prepareLocal).not.toHaveBeenCalled()
  })

  it('prepares then publishes local, authorizes exact cloudAttempt, and commits only on matching ready', async () => {
    const owner = controller()
    const calls: string[] = []
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(pair, mode, 'relay', { local: true, cloud: 'relay' }, catalogFixture),
      prepareLocal: async (selection) => ({
        publish: async () => { calls.push(`local:${selection.activeEpoch}`) },
        close: async () => { calls.push(`close:${selection.activeEpoch}`) }
      }),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: async () => { calls.push('resume') }
      }),
      setCloudAttempt: async (attempt) => { calls.push(`cloud:${attempt?.activeEpoch ?? 'none'}`); return false },
      log: (change) => calls.push(`log:${change.stage}:${change.activeEpoch}`),
      publish: vi.fn()
    })
    await runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'en' }, mode: 'listen' })
    expect(calls).toEqual(['local:1', 'cloud:1'])
    expect(owner.snapshot.phase).toBe('starting')
    expect(owner.snapshot.cloudAttempt?.catalog).toEqual(catalogFixture.identity)
    expect(runtime.cloudReady(1)).toBe(true)
    expect(owner.snapshot).toMatchObject({ phase: 'stable', committed: { activeEpoch: 1 } })
  })

  it('rapid A/B/C publishes only newest prepared local and does not replace old attempt before newest barrier', async () => {
    const owner = controller()
    const releases = new Map<number, () => void>()
    const published: number[] = []
    const attempts: number[] = []
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(pair, mode, 'relay', { local: true, cloud: 'relay' }, catalogFixture),
      prepareLocal: async (selection) => {
        await new Promise<void>((resolve) => releases.set(selection.activeEpoch, resolve))
        return { publish: async () => { published.push(selection.activeEpoch) }, close: async () => undefined }
      },
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: async (attempt) => { if (attempt) attempts.push(attempt.activeEpoch); return false },
      log: vi.fn(), publish: vi.fn()
    })
    const a = runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'en' }, mode: 'listen' })
    await vi.waitFor(() => expect(releases.has(1)).toBe(true))
    const b = runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'ko' }, mode: 'consecutive' })
    const c = runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, mode: 'simultaneous' })
    await vi.waitFor(() => expect(releases.has(3)).toBe(true))
    releases.get(1)?.()
    releases.get(2)?.()
    releases.get(3)?.()
    await Promise.all([a, b, c])
    expect(published).toEqual([3])
    expect(attempts).toEqual([3])
    expect(owner.snapshot.pending?.activeEpoch).toBe(3)
  })

  it('local failure keeps old committed pair, terminal cloud failure cannot resume live, and meeting end clears all facts', async () => {
    const owner = controller()
    const old = createApplicationSelection({ myLanguage: 'ja', meetingLanguage: 'en' }, 'listen', 'relay', { local: true, cloud: 'relay' }, catalogFixture)
    owner.setCommittedForPhaseBoundary(old, 1)
    const resume = vi.fn(async () => undefined)
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'live', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
      drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: resume
    })
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(pair, mode, 'relay', { local: true, cloud: 'relay' }, catalogFixture),
      prepareLocal: async () => { throw new Error('prepare failed') },
      boundary,
      setCloudAttempt: vi.fn(async () => false), log: vi.fn(), publish: vi.fn()
    })
    await runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'ko' }, mode: 'listen' })
    expect(owner.snapshot.committed).toMatchObject({ activeEpoch: 1, pair: { meetingLanguage: 'en' } })
    expect(owner.snapshot.pending).toBeNull()

    const generation = owner.requestSelection(createApplicationSelection({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, 'listen', 'relay', { local: true, cloud: 'relay' }, catalogFixture))
    owner.markLocalApplied(generation)
    const attempt = owner.authorizeCloudAttempt(generation)!
    expect(runtime.cloudFailed(attempt.activeEpoch, 'frozen', false)).toBe(true)
    expect(await runtime.resumeIfControlled(attempt.activeEpoch)).toBe(false)
    expect(resume).not.toHaveBeenCalled()
    runtime.endMeeting()
    expect(owner.snapshot).toMatchObject({ committed: null, pending: null, cloudAttempt: null, epochCounter: 0 })
  })

  it('rejects stale snapshot and unsupported selection before local/cloud side effects', async () => {
    const owner = controller()
    const prepare = vi.fn()
    const cloud = vi.fn()
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => { throw new Error('unsupported_language_pair') },
      prepareLocal: prepare,
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: cloud, log: vi.fn(), publish: vi.fn()
    })
    await expect(runtime.change({ expectedSnapshotRevision: 9, pair: { myLanguage: 'ja', meetingLanguage: 'en' }, mode: 'listen' })).rejects.toThrow('stale_snapshot')
    await expect(runtime.change({ expectedSnapshotRevision: 0, pair: { myLanguage: 'ja', meetingLanguage: 'en' }, mode: 'listen' })).rejects.toThrow('unsupported_language_pair')
    expect(prepare).not.toHaveBeenCalled()
    expect(cloud).not.toHaveBeenCalled()
  })

  it('uses a trusted explicit cloud selection while the effective provider is still local', async () => {
    const owner = controller()
    const selectedByEffectiveMode = vi.fn(() => {
      throw new Error('stale-effective-mode-must-not-reselect')
    })
    const cloud = vi.fn(async () => true)
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: selectedByEffectiveMode,
      prepareLocal: vi.fn(),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: cloud,
      log: vi.fn(),
      publish: vi.fn()
    })
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'listen',
      'relay',
      { local: false, cloud: 'relay' },
      catalogFixture
    )

    await runtime.changeSelection({ expectedSnapshotRevision: 0, selection })

    expect(selectedByEffectiveMode).not.toHaveBeenCalled()
    expect(cloud).toHaveBeenCalledWith(expect.objectContaining({ mode: 'listen', path: 'relay' }))
  })

  it('explicit Local invalidates a pending cloud epoch and awaits provider closure', async () => {
    const owner = controller()
    const closed = deferred<void>()
    const cloud = vi.fn((attempt) => attempt ? Promise.resolve(true) : closed.promise.then(() => false))
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(
        pair, mode, 'relay', { local: false, cloud: 'relay' }, catalogFixture
      ),
      prepareLocal: vi.fn(),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: cloud,
      log: vi.fn(),
      publish: vi.fn()
    })
    await runtime.change({
      expectedSnapshotRevision: 0,
      pair: { myLanguage: 'ja', meetingLanguage: 'en' },
      mode: 'listen'
    })

    let resolved = false
    const stopping = runtime.deactivateCloudForLocal().then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(owner.snapshot.cloudAttempt).toBeNull()
    closed.resolve()
    await stopping
    expect(resolved).toBe(true)
  })

  it('superseded Local degradation does not publish stale effective state', async () => {
    const owner = controller()
    const closed = deferred<void>()
    const publish = vi.fn()
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
      drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
    })
    const degrade = vi.spyOn(boundary, 'degrade')
    const cloud = vi.fn(() => closed.promise.then(() => false))
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(
        pair, mode, 'relay', { local: false, cloud: 'relay' }, catalogFixture
      ),
      prepareLocal: vi.fn(),
      boundary,
      setCloudAttempt: cloud,
      log: vi.fn(),
      publish
    })
    let authorized = true

    const stopping = runtime.deactivateCloudForLocal(() => authorized)
    await vi.waitFor(() => expect(cloud).toHaveBeenCalledWith(null))
    authorized = false
    closed.resolve()
    await stopping

    expect(degrade).toHaveBeenCalledTimes(1)
    expect(publish).not.toHaveBeenCalled()
    await runtime.deactivateCloudForLocal(() => false)
    expect(degrade).toHaveBeenCalledTimes(1)
    expect(cloud).toHaveBeenCalledTimes(1)
  })

  it('accepts initial e1 relay ready registered by LISTEN_START even without a Header transition token', () => {
    const owner = controller()
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'listen',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    const generation = owner.requestSelection(selection)
    owner.markLocalApplied(generation)
    owner.authorizeCloudAttempt(generation)
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: () => selection,
      prepareLocal: vi.fn(),
      boundary: new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'idle', waitUntilIdle: async () => undefined, stopLiveInput: vi.fn(), cancelUnsentLive: vi.fn(),
        drainCommittedLive: async () => undefined, applySelection: async () => undefined, liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
      }),
      setCloudAttempt: vi.fn(async () => false), log: vi.fn(), publish: vi.fn()
    })
    expect(runtime.cloudReady(1)).toBe(true)
    expect(owner.snapshot).toMatchObject({ phase: 'stable', committed: { activeEpoch: 1 } })
  })
})
