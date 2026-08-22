import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanguageController, type LanguageSettingsRepository } from '../src/main/language/LanguageController'
import { LanguageSetupProgressStore } from '../src/main/language/LanguageSetupProgressStore'
import { LanguageHydrator } from '../src/main/language/LanguageHydrator'
import { LanguageSetupDraftCoordinator } from '../src/renderer/src/language/LanguageSetupDraftCoordinator'
import { resolveLanguageCatalogForRuntime } from '../src/main/language/runtimeCatalog'
import { LanguageSettingsStore } from '../src/main/language/LanguageSettingsStore'
import {
  canonicalLanguageSetupBytes,
  createApplicationSelection,
  createRunnableSelection,
  type FlushLanguageSetupProgressCommand,
  type LanguageProfileV1,
  type SaveLanguageSetupProgressCommand,
  type LanguageSetupProgressResult,
  type LanguageSetupProgressV1
} from '../src/shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'
import { productionLanguageCatalog } from '../src/shared/languageCatalog'

function readyProfile(): LanguageProfileV1 {
  return {
    schemaVersion: 1,
    catalogRevision: catalogFixture.identity.catalogRevision,
    catalogManifestSha256: catalogFixture.identity.catalogManifestSha256,
    status: 'complete',
    primaryLanguage: 'ja',
    enabledLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
    defaultMeetingLanguage: 'en',
    preferredMode: 'simultaneous'
  }
}

function repository(fail = false): LanguageSettingsRepository & { writes: unknown[] } {
  return {
    writes: [],
    async write(value) {
      if (fail) throw new Error('disk full')
      this.writes.push(value)
    }
  }
}

describe('T104 Phase B: LanguageController', () => {
  it('blocks Start while loading/needs_setup and allows it only after ready hydration', async () => {
    const controller = new LanguageController(repository(), catalogFixture)
    expect(controller.canStart()).toBe(false)
    controller.finishHydration({ kind: 'needs_setup', reason: 'fresh_install', draft: controller.freshDraft('ja-JP') })
    expect(controller.canStart()).toBe(false)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    expect(controller.canStart()).toBe(true)
  })

  it('commits profile, preferred pair and mode in one durable write', async () => {
    const repo = repository()
    const controller = new LanguageController(repo, catalogFixture)
    controller.finishHydration({ kind: 'needs_setup', reason: 'fresh_install', draft: controller.freshDraft('ja-JP') })
    await controller.completeSetup(readyProfile(), 0)
    expect(repo.writes).toHaveLength(1)
    expect(controller.snapshot).toMatchObject({ hydration: 'ready', snapshotRevision: 1, preferredPair: { myLanguage: 'ja', meetingLanguage: 'en' }, preferredMode: 'simultaneous' })
  })

  it('does not advance state when persistence fails or expected revision is stale', async () => {
    const failed = new LanguageController(repository(true), catalogFixture)
    failed.finishHydration({ kind: 'needs_setup', reason: 'fresh_install', draft: failed.freshDraft('ja') })
    await expect(failed.completeSetup(readyProfile(), 0)).rejects.toThrow('disk full')
    expect(failed.snapshot.snapshotRevision).toBe(0)

    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    await expect(controller.saveProfile(readyProfile(), 99)).rejects.toThrow('stale_snapshot')
  })

  it('keeps an active meeting epoch unchanged when profile settings change and pins active languages', async () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const selection = createRunnableSelection({ myLanguage: 'ja', meetingLanguage: 'en' }, 'simultaneous', 'relay', catalogFixture)
    controller.setCommittedForPhaseBoundary(selection, 1)
    await controller.saveProfile({ ...readyProfile(), enabledLanguages: ['ja', 'ko'], defaultMeetingLanguage: 'ko' }, 0)
    expect(controller.snapshot.committed?.activeEpoch).toBe(1)
    expect(controller.snapshot.committed?.pair).toEqual({ myLanguage: 'ja', meetingLanguage: 'en' })
    expect(controller.snapshot.pinnedActiveLanguages).toEqual(['en'])
  })

  it('coalesces rapid desired changes and commits only the latest authorized selection', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const en = createRunnableSelection({ myLanguage: 'ja', meetingLanguage: 'en' }, 'listen', 'relay', catalogFixture)
    const ko = createRunnableSelection({ myLanguage: 'ja', meetingLanguage: 'ko' }, 'consecutive', 'relay', catalogFixture)
    const zh = createRunnableSelection({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, 'simultaneous', 'relay', catalogFixture)
    const a = controller.requestSelection(en)
    controller.requestSelection(ko)
    const c = controller.requestSelection(zh)
    expect(controller.authorizeSelection(a)).toBe(false)
    expect(controller.authorizeSelection(c)).toBe(true)
    expect(controller.snapshot.pending?.pair.meetingLanguage).toBe('zh-Hans')
  })

  it('persists setup progress with revision CAS, canonical bytes, and idempotent replay', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-progress-'))
    const store = new LanguageSetupProgressStore(dir)
    const progress: LanguageSetupProgressV1 = {
      storageVersion: 1,
      kind: 'incomplete',
      progressRevision: 1,
      catalogRevision: catalogFixture.identity.catalogRevision,
      catalogManifestSha256: catalogFixture.identity.catalogManifestSha256,
      currentStep: 1,
      draft: { ...new LanguageController(repository(), catalogFixture).freshDraft('ja'), confirmedThroughStep: 0 }
    }
    const command = { kind: 'save_setup_progress' as const, clientSaveSequence: 1, expectedProgressRevision: 0, progress }
    await expect(store.save(command)).resolves.toEqual({ kind: 'setup_progress_saved', clientSaveSequence: 1, progressRevision: 1 })
    await expect(store.save(command)).resolves.toEqual({ kind: 'setup_progress_saved', clientSaveSequence: 1, progressRevision: 1 })
    await expect(store.save({ ...command, clientSaveSequence: 2 })).resolves.toMatchObject({ kind: 'stale_setup_progress', currentProgressRevision: 1 })
    expect(await readFile(join(dir, 'language-setup-progress.json'))).toEqual(canonicalLanguageSetupBytes(progress))
  })

  it('classifies malformed/currentStep/persisted-zero/future progress without overwriting raw bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-progress-'))
    const path = join(dir, 'language-setup-progress.json')
    const store = new LanguageSetupProgressStore(dir)
    await writeFile(path, '{truncated')
    await expect(store.load()).resolves.toMatchObject({ kind: 'setup_progress_corrupt', reason: 'malformed_json' })
    await writeFile(path, JSON.stringify({ storageVersion: 2 }))
    await expect(store.load()).resolves.toEqual({ kind: 'setup_progress_future_version', foundVersion: 2 })
    await writeFile(path, JSON.stringify({ storageVersion: 1, kind: 'incomplete', progressRevision: 0 }))
    await expect(store.load()).resolves.toMatchObject({ kind: 'setup_progress_corrupt', reason: 'schema_invalid' })
  })

  it('quarantines corrupt progress only when raw SHA matches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-progress-'))
    const path = join(dir, 'language-setup-progress.json')
    const store = new LanguageSetupProgressStore(dir)
    await writeFile(path, '{bad')
    const loaded = await store.load()
    if (loaded.kind !== 'setup_progress_corrupt') throw new Error('expected corrupt')
    await expect(store.reset('0'.repeat(64))).resolves.toMatchObject({ kind: 'stale_setup_progress_reset' })
    await expect(store.reset(loaded.rawSha256)).resolves.toMatchObject({ kind: 'setup_progress_reset', quarantinedRawSha256: loaded.rawSha256 })
    await expect(store.load()).resolves.toEqual({ kind: 'absent', progressRevision: 0 })
  })

  it('uses one 10-second hydrate deadline per generation and ignores late or stale results', async () => {
    vi.useFakeTimers()
    try {
      const states: string[] = []
      let resolveFirst: ((state: { kind: 'ready'; profile: LanguageProfileV1 }) => void) | undefined
      const first = new Promise<{ kind: 'ready'; profile: LanguageProfileV1 }>((resolve) => { resolveFirst = resolve })
      const hydrator = new LanguageHydrator((state) => states.push(state.kind), 10_000)
      const generation = hydrator.start(() => first)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(states).toEqual(['loading', 'read_error'])
      resolveFirst?.({ kind: 'ready', profile: readyProfile() })
      await Promise.resolve()
      expect(states).toEqual(['loading', 'read_error'])
      expect(hydrator.retry(generation - 1, async () => ({ kind: 'ready', profile: readyProfile() }))).toBeNull()
      const retry = hydrator.retry(generation, async () => ({ kind: 'ready', profile: readyProfile() }))
      expect(retry).toBe(2)
      await vi.runAllTimersAsync()
      expect(states.slice(-2)).toEqual(['loading', 'ready'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts one exact failed hydrate generation and rejects duplicate or stale retry I/O', async () => {
    const states: Array<{ kind: string; hydrateGeneration: number }> = []
    const hydrator = new LanguageHydrator((state) => states.push(state), 10_000)
    const failed = hydrator.start(async () => {
      throw new Error('disk unavailable')
    })
    await vi.waitFor(() => expect(states.at(-1)?.kind).toBe('read_error'))

    expect(hydrator.retryLifecycle(failed - 1, async () => ({ kind: 'ready', profile: readyProfile() }))).toEqual({
      kind: 'stale_hydrate_generation',
      currentHydrateGeneration: failed
    })
    const accepted = hydrator.retryLifecycle(failed, async () => ({ kind: 'ready', profile: readyProfile() }))
    expect(accepted).toEqual({ kind: 'hydrate_retry_started', hydrateGeneration: failed + 1 })
    expect(hydrator.retryLifecycle(failed, async () => ({ kind: 'ready', profile: readyProfile() }))).toEqual({
      kind: 'stale_hydrate_generation',
      currentHydrateGeneration: failed + 1
    })
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject({ kind: 'ready', hydrateGeneration: failed + 1 }))
  })

  it('keeps one setup save in flight, coalesces the latest draft, and flushes exact close ACK', async () => {
    const saves: Array<{ command: LanguageSetupProgressResult; resolve: () => void }> = []
    const sent: Array<{ clientSaveSequence: number; progress: LanguageSetupProgressV1 }> = []
    const flushes: Array<{ kind: 'flush_setup_progress'; throughClientSaveSequence: number; expectedProgressRevision: number }> = []
    const coordinator = new LanguageSetupDraftCoordinator({
      save: async (command) => {
        sent.push(command)
        await new Promise<void>((resolve) => saves.push({ command: { kind: 'setup_progress_saved', clientSaveSequence: command.clientSaveSequence, progressRevision: command.progress.progressRevision }, resolve }))
        return saves.at(-1)?.command ?? { kind: 'stale_setup_progress', clientSaveSequence: command.clientSaveSequence, currentProgressRevision: 0 }
      },
      flush: async (command) => {
        flushes.push(command)
        return { kind: 'setup_progress_flushed', throughClientSaveSequence: command.throughClientSaveSequence, progressRevision: command.expectedProgressRevision }
      }
    })
    const base = new LanguageController(repository(), catalogFixture).freshDraft('ja')
    coordinator.queue({ ...base, enabledLanguages: ['ja', 'en'] }, 2)
    coordinator.queue({ ...base, enabledLanguages: ['ja', 'ko'] }, 2)
    coordinator.queue({ ...base, enabledLanguages: ['ja', 'zh-Hans'] }, 2)
    expect(sent).toHaveLength(1)
    saves[0]?.resolve()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]?.progress.draft.enabledLanguages).toEqual(['ja', 'zh-Hans'])
    const close = coordinator.requestClose()
    saves[1]?.resolve()
    await expect(close).resolves.toBe(true)
    expect(flushes).toEqual([{ kind: 'flush_setup_progress', throughClientSaveSequence: 2, expectedProgressRevision: 2 }])
  })

  it('resumes a persisted setup revision instead of replaying expected revision zero', async () => {
    const sent: SaveLanguageSetupProgressCommand[] = []
    const coordinator = new LanguageSetupDraftCoordinator({
      save: async (command) => {
        sent.push(command)
        return {
          kind: 'setup_progress_saved',
          clientSaveSequence: command.clientSaveSequence,
          progressRevision: command.progress.progressRevision
        }
      },
      flush: async (command) => ({
        kind: 'setup_progress_flushed',
        throughClientSaveSequence: command.throughClientSaveSequence,
        progressRevision: command.expectedProgressRevision
      })
    }, undefined, 4)
    coordinator.queue(new LanguageController(repository(), catalogFixture).freshDraft('ja'), 1)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({
      expectedProgressRevision: 4,
      progress: { progressRevision: 5 }
    })
  })

  it('retries the exact latest draft and flush for Cmd+Q within one bounded deadline', async () => {
    vi.useFakeTimers()
    try {
      const saves: SaveLanguageSetupProgressCommand[] = []
      const flushes: FlushLanguageSetupProgressCommand[] = []
      let saveAttempts = 0
      let flushAttempts = 0
      const coordinator = new LanguageSetupDraftCoordinator({
        save: async (command) => {
          saves.push(command)
          saveAttempts += 1
          if (saveAttempts === 1) throw new Error('response lost')
          return {
            kind: 'setup_progress_saved',
            clientSaveSequence: command.clientSaveSequence,
            progressRevision: command.progress.progressRevision
          }
        },
        flush: async (command) => {
          flushes.push(command)
          flushAttempts += 1
          return flushAttempts === 1
            ? { kind: 'setup_lifecycle_failed', operation: 'flush', code: 'flush_failed', retryable: true, progressRevision: command.expectedProgressRevision }
            : { kind: 'setup_progress_flushed', throughClientSaveSequence: command.throughClientSaveSequence, progressRevision: command.expectedProgressRevision }
        }
      })
      const draft = new LanguageController(repository(), catalogFixture).freshDraft('ja')
      coordinator.queue({ ...draft, enabledLanguages: ['ja', 'en'] }, 2)
      await vi.waitFor(() => expect(saveAttempts).toBe(1))
      const quit = coordinator.requestQuit({ deadlineMs: 8_000, retryDelayMs: 100 })
      await vi.runAllTimersAsync()
      await expect(quit).resolves.toBe(true)
      expect(saves).toHaveLength(2)
      expect(saves[1]).toEqual(saves[0])
      expect(flushes).toHaveLength(2)
      expect(flushes[1]).toEqual(flushes[0])
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts fixture injection only for unpackaged E2E tests and rejects production/package use', () => {
    const fixture = JSON.stringify(catalogFixture)
    expect(catalogFixture.listed.map((language) => language.id)).toEqual([
      'en', 'ja', 'zh-Hans', 'ko', 'es', 'fr',
      'de', 'pt-BR', 'hi', 'id', 'vi', 'ar'
    ])
    expect(resolveLanguageCatalogForRuntime({ JIDO_LANGUAGE_FIXTURE: fixture, JIDO_E2E: '1', NODE_ENV: 'test' }, false).identity).toEqual(catalogFixture.identity)
    expect(() => resolveLanguageCatalogForRuntime({ JIDO_LANGUAGE_FIXTURE: fixture, NODE_ENV: 'test' }, false)).toThrow('language_fixture_forbidden')
    expect(() => resolveLanguageCatalogForRuntime({ JIDO_LANGUAGE_FIXTURE: fixture, JIDO_E2E: '1', NODE_ENV: 'production' }, false)).toThrow('language_fixture_forbidden')
    expect(() => resolveLanguageCatalogForRuntime({ JIDO_LANGUAGE_FIXTURE: fixture, JIDO_E2E: '1', NODE_ENV: 'test' }, true)).toThrow('language_fixture_forbidden')
    expect(resolveLanguageCatalogForRuntime({}, true)).toBe(productionLanguageCatalog)
  })

  it('hydrates a separate atomic language settings file and preserves future versions read-only', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-settings-'))
    const store = new LanguageSettingsStore(dir, catalogFixture)
    await expect(store.load({ myLang: 'ja', meetingLang: 'auto' })).resolves.toMatchObject({ kind: 'needs_setup', reason: 'legacy_auto_requires_target' })
    await store.write({ languageProfile: readyProfile(), preferredPair: { myLanguage: 'ja', meetingLanguage: 'en' }, preferredMode: 'simultaneous', snapshotRevision: 1 })
    await expect(store.load({})).resolves.toEqual({ kind: 'ready', profile: readyProfile() })
    await writeFile(join(dir, 'language-settings.json'), JSON.stringify({ schemaVersion: 9, opaque: 'keep-me' }))
    await expect(store.load({})).resolves.toEqual({ kind: 'future_version', foundVersion: 9 })
    expect(await readFile(join(dir, 'language-settings.json'), 'utf8')).toContain('keep-me')
  })

  it('S11-6/S11-7 joins local and cloud facts only when the complete EpochPair is current', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'listen',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    const generation = controller.requestSelection(selection)
    const epoch = controller.snapshot.pending?.activeEpoch
    expect(epoch).toBe(1)
    expect(controller.markCloudReady(epoch!)).toBe(false)
    expect(controller.snapshot.committed).toBeNull()
    expect(controller.markLocalApplied(generation)).toBe(true)
    expect(controller.snapshot.localApplied).toMatchObject({ application: 'local', activeEpoch: epoch })
    expect(controller.authorizeCloudAttempt(generation)).toMatchObject({ application: 'cloud', path: 'relay', activeEpoch: epoch })
    expect(controller.markCloudReady(epoch!)).toBe(true)
    expect(controller.snapshot).toMatchObject({ phase: 'stable', committed: { activeEpoch: epoch }, cloudApplication: { kind: 'applied' } })
  })

  it('S11-1 rapid A/B/C is LWW and keeps old cloudAttempt until the newest authorization barrier', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const select = (target: 'en' | 'ko' | 'zh-Hans') => createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: target },
      'listen',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    const a = controller.requestSelection(select('en'))
    controller.markLocalApplied(a)
    const attemptA = controller.authorizeCloudAttempt(a)
    expect(attemptA?.pair.meetingLanguage).toBe('en')
    const b = controller.requestSelection(select('ko'))
    const c = controller.requestSelection(select('zh-Hans'))
    expect(controller.markLocalApplied(b)).toBe(false)
    expect(controller.authorizeCloudAttempt(b)).toBeNull()
    expect(controller.currentCloudAttempt()).toEqual(attemptA)
    expect(controller.markLocalApplied(c)).toBe(true)
    expect(controller.currentCloudAttempt()).toEqual(attemptA)
    expect(controller.authorizeCloudAttempt(c)?.pair.meetingLanguage).toBe('zh-Hans')
    expect(controller.currentCloudAttempt()?.activeEpoch).toBe(3)
  })

  it('S11-7 rolls back local failure, keeps capture meeting state, and terminal cloud failure cannot revive', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const original = createRunnableSelection({ myLanguage: 'ja', meetingLanguage: 'en' }, 'listen', 'local', catalogFixture)
    controller.setCommittedForPhaseBoundary(original, 1)
    const target = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'ko' },
      'consecutive',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    const generation = controller.requestSelection(target)
    expect(controller.failLocal(generation)).toBe(true)
    expect(controller.snapshot).toMatchObject({ phase: 'stable', committed: { pair: { meetingLanguage: 'en' } }, pending: null })

    const retry = controller.requestSelection(target)
    controller.markLocalApplied(retry)
    const attempt = controller.authorizeCloudAttempt(retry)!
    controller.markCloudFailure(attempt.activeEpoch, 'unsupported_language_pair', false)
    expect(controller.snapshot).toMatchObject({ phase: 'degraded', cloudAttempt: null, cloudApplication: { kind: 'unavailable', retryable: false, reason: 'unsupported_language_pair' } })
    expect(controller.markCloudReady(attempt.activeEpoch)).toBe(false)
    expect(controller.currentCloudAttempt()).toBeNull()
    controller.endMeeting()
    expect(controller.snapshot).toMatchObject({ committed: null, pending: null, localApplied: null, cloudAttempt: null, cloudApplied: null, epochCounter: 0, phase: 'stable' })
  })

  it('S11-7 cloud-only treats local as not_required and commits only on current ready', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'zh-Hans' },
      'simultaneous',
      'relay',
      { local: false, cloud: 'relay' },
      catalogFixture
    )
    const generation = controller.requestSelection(selection)
    const attempt = controller.authorizeCloudAttempt(generation)!
    expect(controller.snapshot.localApplication).toEqual({ kind: 'not_required' })
    expect(controller.markCloudReady(attempt.activeEpoch)).toBe(true)
    expect(controller.snapshot.committed).toMatchObject({ pair: { meetingLanguage: 'zh-Hans' }, mode: 'simultaneous' })
    expect(controller.snapshot.localApplied).toBeNull()
  })

  it('S11-6 local-only commit clears the previous cloud attempt/applied facts atomically', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    controller.finishHydration({ kind: 'ready', profile: readyProfile() })
    const cloud = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'listen',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    controller.setCommittedForPhaseBoundary(cloud, 1)
    const local = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'ko' },
      'consecutive',
      'local',
      { local: true, cloud: false },
      catalogFixture
    )
    const generation = controller.requestSelection(local)
    expect(controller.markLocalApplied(generation)).toBe(true)
    expect(controller.snapshot).toMatchObject({
      committed: { activeEpoch: 2, pair: { meetingLanguage: 'ko' } },
      cloudAttempt: null,
      cloudApplied: null,
      cloudPath: 'none',
      cloudApplication: { kind: 'not_required' }
    })
  })
})
