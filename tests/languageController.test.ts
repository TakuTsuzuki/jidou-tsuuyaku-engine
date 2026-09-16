import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanguageController, type LanguageSettingsRepository } from '../src/main/language/LanguageController'
import { resolveLanguageCatalogForRuntime } from '../src/main/language/runtimeCatalog'
import { LanguageSettingsStore } from '../src/main/language/LanguageSettingsStore'
import {
  createApplicationSelection,
  createRunnableSelection,
  type LanguageProfileV1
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

  it('AP-94 (C-1): commit 済 epoch へ relay が再入場したら受理する(retryable 縮退からの回復)', () => {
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
    expect(controller.markLocalApplied(generation)).toBe(true)
    const attempt = controller.authorizeCloudAttempt(generation)!
    expect(controller.markCloudReady(attempt.activeEpoch)).toBe(true)
    expect(controller.snapshot.pending).toBeNull()
    // relay 断(retryable): attempt は保持、pending は commit 済で無い
    expect(controller.markCloudFailure(attempt.activeEpoch, 'connection_failed', true)).toBe(true)
    expect(controller.snapshot).toMatchObject({ phase: 'degraded', cloudApplication: { kind: 'degraded', retryable: true } })
    // 再接続 ready。旧実装は pending 必須で常に false → relay が client.stop()+degrade を繰り返し、
    // 同一 generation の Boost 復帰(S61-2)が成立しなかった
    expect(controller.markCloudReady(attempt.activeEpoch)).toBe(true)
    expect(controller.snapshot).toMatchObject({ phase: 'stable', cloudApplication: { kind: 'applied' }, pendingMessage: null })
    // 別 epoch の ready は受理しない
    expect(controller.markCloudReady(attempt.activeEpoch + 1)).toBe(false)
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

  it('keeps the suspended mode/path basis until a rebuilt distinct runtime actually commits', () => {
    const controller = new LanguageController(repository(), catalogFixture)
    const original = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'consecutive',
      'local',
      { local: true, cloud: false },
      catalogFixture
    )
    controller.setCommittedForPhaseBoundary(original, 1)
    controller.requestListenOnlyPreferencesTransition(2)

    const failed = controller.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'ko' },
      3
    )
    expect(failed).not.toBeNull()
    expect(controller.failLocal(failed!)).toBe(true)

    const retry = controller.requestRuntimePairTransition(
      { myLanguage: 'ja', meetingLanguage: 'zh-Hans' },
      4
    )
    expect(retry).not.toBeNull()
    expect(controller.snapshot.pending).toMatchObject({
      mode: 'consecutive',
      displayPath: 'local',
      pair: { myLanguage: 'ja', meetingLanguage: 'zh-Hans' }
    })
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
