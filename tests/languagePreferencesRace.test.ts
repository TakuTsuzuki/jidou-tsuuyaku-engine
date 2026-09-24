import { readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import type {
  LanguagePreferencesCommand,
  LanguagePreferencesSnapshot,
  LanguagePreferencesV2
} from '../src/shared/languagePreferences'
import { LanguagePreferencesStore } from '../src/main/language/LanguagePreferencesStore'
import {
  LanguagePreferencesService,
  type LanguagePreferencesRepository
} from '../src/main/language/LanguagePreferencesService'
import { registerLanguagePreferencesIpc } from '../src/main/language/registerLanguagePreferencesIpc'
import { compositionRootFile, readCompositionRoot } from './helpers/compositionRoot'

function preferences(overrides: Partial<LanguagePreferencesV2> = {}): LanguagePreferencesV2 {
  return {
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'ja',
    otherLanguage: 'en',
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null,
    ...overrides
  }
}

function ready(overrides: Partial<LanguagePreferencesV2> = {}): LanguagePreferencesSnapshot {
  return {
    hydration: 'ready',
    preferences: preferences(overrides),
    selectableLanguages: SELECTABLE_LANGUAGE_IDS,
    pending: false,
    issue: 'none'
  }
}

class FakeRepository implements LanguagePreferencesRepository {
  loadCalls = 0
  saveCalls = 0
  latestV1MtimeCalls = 0
  loadResult: Awaited<ReturnType<LanguagePreferencesRepository['load']>> = {
    kind: 'ready', preferences: preferences()
  }
  latestV1MtimeResult: number | null = null
  saveImpl: LanguagePreferencesRepository['save'] = async (next, expectedRevision) => ({
    ok: true,
    preferences: { ...next, revision: expectedRevision + 1 }
  })

  async load(): ReturnType<LanguagePreferencesRepository['load']> {
    this.loadCalls += 1
    return this.loadResult
  }

  async latestV1Mtime(): Promise<number | null> {
    this.latestV1MtimeCalls += 1
    return this.latestV1MtimeResult
  }

  async save(
    next: LanguagePreferencesV2,
    expectedRevision: number,
    signal?: AbortSignal
  ): ReturnType<LanguagePreferencesRepository['save']> {
    this.saveCalls += 1
    return this.saveImpl(next, expectedRevision, signal)
  }
}

describe('Language Settings V2 Phase 3: hydrate and sticky initialization', () => {
  it.each(['vi','id','hi','ar'] as const)('migrates deferred %s without silently starting a different pair', async language => {
    const store = new FakeRepository()
    store.loadResult = {kind:'ready',preferences:preferences({otherLanguage:language})}
    const service = new LanguagePreferencesService({store,preferredSystemLanguages:['ja-JP']})
    const result = await service.hydrate()
    expect(result.preferences).toMatchObject({selfLanguage:'ja',otherLanguage:null,revision:2})
    expect(result.issue).toBe('migration_review_required')
    expect(result.selectableLanguages).not.toContain(language)
  })

  it('hydrates once, persists a fresh OS-derived pair through save, and never exposes raw OS tags', async () => {
    const store = new FakeRepository()
    store.loadResult = { kind: 'fresh_candidate' }
    const service = new LanguagePreferencesService({
      store,
      preferredSystemLanguages: ['ja-JP', 'en-US']
    })

    const [first, second] = await Promise.all([service.hydrate(), service.hydrate()])

    expect(store.loadCalls).toBe(1)
    expect(store.saveCalls).toBe(1)
    expect(first).toEqual(second)
    expect(first).toEqual(ready())
    expect(JSON.stringify(first)).not.toContain('ja-JP')
    expect(JSON.stringify(first)).not.toContain('en-US')
  })

  it('uses injected OS languages for a V1 core-external migration and publishes the review issue', async () => {
    const store = new FakeRepository()
    store.loadResult = {
      kind: 'migration_candidate',
      languageSettings: { primaryLanguage: 'ru', defaultMeetingLanguage: 'en' },
      legacySettings: null,
      v1MtimeAtMigration: 777
    }
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: ['ko-KR'] })

    expect(await service.hydrate()).toEqual({
      ...ready({ selfLanguage: 'ko', v1MtimeAtMigration: 777 }),
      issue: 'migration_review_required'
    })
  })

  it('does not use OS languages to recalculate an existing V2 file', async () => {
    const store = new FakeRepository()
    store.loadResult = {
      kind: 'ready',
      preferences: preferences({ selfLanguage: 'en', otherLanguage: 'ja', selfLanguageSource: 'system' })
    }
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: ['ko-KR'] })

    const snapshot = await service.hydrate()

    expect(snapshot.preferences).toMatchObject({ selfLanguage: 'en', otherLanguage: 'ja' })
    expect(store.saveCalls).toBe(0)
  })

  it.each([
    { kind: 'read_error', reason: 'parse_error' },
    { kind: 'read_error', reason: 'io_error' },
    { kind: 'future_version', foundVersion: 3 }
  ] as const)('returns a failure snapshot instead of throwing for $kind', async (loadResult) => {
    const store = new FakeRepository()
    store.loadResult = loadResult
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: ['en-US'] })

    await expect(service.hydrate()).resolves.toMatchObject({
      hydration: 'read_error',
      preferences: { selfLanguage: 'en', otherLanguage: null },
      pending: false
    })
  })

  it('continues with an ephemeral ready snapshot and save_failed issue when first persistence fails', async () => {
    const store = new FakeRepository()
    store.loadResult = { kind: 'fresh_candidate' }
    store.saveImpl = async () => ({ ok: false, reason: 'write_failed', currentRevision: null })
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: ['ja-JP'] })

    await expect(service.hydrate()).resolves.toEqual({ ...ready({ revision: 0 }), issue: 'save_failed' })
  })

  it('detects a rollback-era V1 mtime once, advances the fingerprint, and does not remigrate the pair', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-v2-rollback-'))
    const v2Path = join(dir, 'language-preferences-v2.json')
    const v1Path = join(dir, 'language-settings.json')
    await writeFile(v2Path, JSON.stringify(preferences({ revision: 4, v1MtimeAtMigration: 1000 })))
    await writeFile(v1Path, JSON.stringify({ languageProfile: { primaryLanguage: 'ko', defaultMeetingLanguage: 'zh' } }))
    await utimes(v1Path, 2000, 2000)

    const first = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['ko-KR']
    })
    const firstSnapshot = await first.hydrate()
    expect(firstSnapshot).toMatchObject({
      preferences: { revision: 5, selfLanguage: 'ja', otherLanguage: 'en' },
      issue: 'v1_modified_after_rollback'
    })
    const persisted = JSON.parse(await readFile(v2Path, 'utf8')) as LanguagePreferencesV2
    expect(persisted.v1MtimeAtMigration).toBe((await stat(v1Path)).mtimeMs)

    const restarted = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['en-US']
    })
    await expect(restarted.hydrate()).resolves.toEqual({
      ...ready({ revision: 5, v1MtimeAtMigration: persisted.v1MtimeAtMigration })
    })
  })

  it('does not emit or rewrite when the current V1 mtime equals the stored fingerprint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-v2-rollback-equal-'))
    const v2Path = join(dir, 'language-preferences-v2.json')
    const v1Path = join(dir, 'language-settings.json')
    await writeFile(v1Path, JSON.stringify({ languageProfile: { primaryLanguage: 'ko' } }))
    await utimes(v1Path, 2000, 2000)
    const mtime = (await stat(v1Path)).mtimeMs
    await writeFile(v2Path, JSON.stringify(preferences({ revision: 4, v1MtimeAtMigration: mtime })))

    const service = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['ko-KR']
    })
    await expect(service.hydrate()).resolves.toEqual(ready({ revision: 4, v1MtimeAtMigration: mtime }))
    expect((JSON.parse(await readFile(v2Path, 'utf8')) as LanguagePreferencesV2).revision).toBe(4)
  })

  it('ignores settings files without a language pair when checking rollback changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-v2-unrelated-v1-'))
    const v2Path = join(dir, 'language-preferences-v2.json')
    await writeFile(v2Path, JSON.stringify(preferences({ revision: 4, v1MtimeAtMigration: null })))
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ processingMode: 'local' }))
    const service = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['ko-KR']
    })

    await expect(service.hydrate()).resolves.toEqual(ready({ revision: 4, v1MtimeAtMigration: null }))
    expect((JSON.parse(await readFile(v2Path, 'utf8')) as LanguagePreferencesV2).revision).toBe(4)
  })

  it('does not treat an unrelated full settings save as a rollback-era V1 language change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-v2-unrelated-settings-save-'))
    const v2Path = join(dir, 'language-preferences-v2.json')
    await writeFile(v2Path, JSON.stringify(preferences({ revision: 4, v1MtimeAtMigration: null })))
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ ...DEFAULT_SETTINGS, openaiApiKey: 'unrelated-setting-change' })
    )
    const service = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['ko-KR']
    })

    await expect(service.hydrate()).resolves.toEqual(ready({ revision: 4, v1MtimeAtMigration: null }))
    expect((JSON.parse(await readFile(v2Path, 'utf8')) as LanguagePreferencesV2).revision).toBe(4)
  })

  it('pins the dedicated V1 language mtime during initial migration', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'language-v2-initial-fingerprint-'))
    const profilePath = join(dir, 'language-settings.json')
    const legacyPath = join(dir, 'settings.json')
    await writeFile(profilePath, JSON.stringify({ languageProfile: { primaryLanguage: 'ja', defaultMeetingLanguage: 'en' } }))
    await writeFile(legacyPath, JSON.stringify({ myLang: 'en', meetingLang: 'ja' }))
    await utimes(profilePath, 1000, 1000)
    await utimes(legacyPath, 2000, 2000)
    const service = new LanguagePreferencesService({
      store: new LanguagePreferencesStore(dir),
      preferredSystemLanguages: ['ko-KR']
    })

    const hydrated = await service.hydrate()
    expect(hydrated.preferences).toMatchObject({ selfLanguage: 'ja', otherLanguage: 'en' })
    expect(hydrated.preferences.v1MtimeAtMigration).toBe((await stat(profilePath)).mtimeMs)
  })
})

describe('Language Settings V2 Phase 3: command CAS, deadline, and retry', () => {
  it('starts LF-16 only after a successful pair save and never after save failure', async () => {
    const transition = vi.fn()
    const store = new FakeRepository()
    const service = new LanguagePreferencesService({
      store,
      preferredSystemLanguages: [],
      requestRuntimePairTransition: transition
    })
    await service.hydrate()

    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
    })).resolves.toMatchObject({ ok: true })
    expect(transition).toHaveBeenCalledTimes(1)
    expect(transition).toHaveBeenCalledWith(
      { selfLanguage: 'ja', otherLanguage: 'ko' },
      2
    )

    store.saveImpl = async () => ({ ok: false, reason: 'write_failed', currentRevision: 2 })
    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'en', expectedRevision: 2
    })).resolves.toMatchObject({ ok: false, reason: 'save_failed' })
    expect(transition).toHaveBeenCalledTimes(1)
  })

  it('keeps a durable preferences success when the main-internal runtime port rejects', async () => {
    const service = new LanguagePreferencesService({
      store: new FakeRepository(),
      preferredSystemLanguages: [],
      requestRuntimePairTransition: () => { throw new Error('runtime_stale') }
    })
    await service.hydrate()

    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
    })).resolves.toMatchObject({
      ok: true,
      snapshot: { preferences: { revision: 2, selfLanguage: 'ja', otherLanguage: 'ko' } }
    })
  })

  it('saves each edited field independently, including a same-language self-only change', async () => {
    const store = new FakeRepository()
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
    await service.hydrate()

    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
    })).resolves.toMatchObject({
      ok: true,
      snapshot: { preferences: { revision: 2, selfLanguage: 'ja', otherLanguage: 'ko', selfLanguageSource: 'user' } }
    })
    store.loadResult = { kind: 'ready', preferences: preferences({ revision: 2, selfLanguage: 'ja', otherLanguage: 'ko' }) }
    await expect(service.execute({
      kind: 'set_self_language', selfLanguage: 'ko', expectedRevision: 2
    })).resolves.toMatchObject({
      ok: true,
      snapshot: { preferences: { revision: 3, selfLanguage: 'ko', otherLanguage: 'ko', selfLanguageSource: 'user' } }
    })
  })

  it.each([
    [null, 'invalid_command'],
    [{}, 'invalid_command'],
    [{ kind: 'unknown' }, 'invalid_command'],
    [{ kind: 'set_pair', selfLanguage: 'ru', otherLanguage: 'en', expectedRevision: 1 }, 'unknown_language'],
    [{ kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'en', expectedRevision: -1 }, 'invalid_command']
  ])('rejects invalid command %# with typed %s and no write', async (command, reason) => {
    const store = new FakeRepository()
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
    await service.hydrate()
    const writes = store.saveCalls

    await expect(service.execute(command as LanguagePreferencesCommand)).resolves.toMatchObject({ ok: false, reason })
    expect(store.saveCalls).toBe(writes)
  })

  it('keeps the previous snapshot on stale revision and serializes rapid commands', async () => {
    const store = new FakeRepository()
    store.saveImpl = async () => ({ ok: false, reason: 'stale_revision', currentRevision: 2 })
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
    await service.hydrate()
    const before = service.snapshot

    const [first, second] = await Promise.all([
      service.execute({ kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1 }),
      service.execute({ kind: 'set_pair', selfLanguage: 'en', otherLanguage: 'ja', expectedRevision: 1 })
    ])

    expect(first).toMatchObject({ ok: false, reason: 'stale_revision' })
    expect(second).toMatchObject({ ok: false, reason: 'stale_revision' })
    expect(service.snapshot).toEqual(before)
  })

  it('turns an unexpected repository rejection into save_failed and always clears pending', async () => {
    const store = new FakeRepository()
    store.saveImpl = async () => { throw new Error('injected_write_rejection') }
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
    await service.hydrate()

    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
    })).resolves.toMatchObject({ ok: false, reason: 'save_failed' })
    expect(service.snapshot).toMatchObject({
      hydration: 'ready',
      pending: false,
      issue: 'save_failed',
      preferences: { revision: 1, selfLanguage: 'ja', otherLanguage: 'en' }
    })
  })

  it('treats stale-after-response-loss as success only when reload exactly matches the intended value', async () => {
    const store = new FakeRepository()
    store.saveImpl = async () => ({ ok: false, reason: 'stale_revision', currentRevision: 2 })
    store.loadResult = { kind: 'ready', preferences: preferences() }
    const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
    await service.hydrate()
    store.loadResult = {
      kind: 'ready',
      preferences: preferences({ revision: 2, otherLanguage: 'ko', selfLanguageSource: 'user' })
    }

    await expect(service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
    })).resolves.toMatchObject({ ok: true, snapshot: { preferences: { revision: 2, otherLanguage: 'ko' } } })
  })

  it('aborts a blocked save at the exact 8 second main deadline and never publishes a late result', async () => {
    vi.useFakeTimers()
    try {
      const store = new FakeRepository()
      store.saveImpl = (_next, _revision, signal) => new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve({ ok: false, reason: 'write_failed', currentRevision: 1 }), { once: true })
      })
      const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
      await service.hydrate()
      const operation = service.execute({
        kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
      })
      await vi.advanceTimersByTimeAsync(7_999)
      expect(service.snapshot.pending).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      await expect(operation).resolves.toMatchObject({ ok: false, reason: 'deadline_exceeded' })
      expect(service.snapshot).toEqual(ready())
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries the same command after deadline without a duplicate write or revision increment', async () => {
    vi.useFakeTimers()
    try {
      const store = new FakeRepository()
      let first = true
      store.saveImpl = (next, expectedRevision, signal) => {
        if (!first) {
          return Promise.resolve({ ok: true, preferences: { ...next, revision: expectedRevision + 1 } })
        }
        first = false
        return new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve({ ok: false, reason: 'write_failed', currentRevision: 1 }), { once: true })
        })
      }
      const service = new LanguagePreferencesService({ store, preferredSystemLanguages: [] })
      await service.hydrate()
      const command = {
        kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1
      } as const

      const timedOut = service.execute(command)
      await vi.advanceTimersByTimeAsync(8_000)
      await expect(timedOut).resolves.toMatchObject({ ok: false, reason: 'deadline_exceeded' })
      await expect(service.execute(command)).resolves.toMatchObject({
        ok: true,
        snapshot: { preferences: { revision: 2, selfLanguage: 'ja', otherLanguage: 'ko' } }
      })
      expect(store.saveCalls).toBe(2)
      expect(service.snapshot.preferences.revision).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

type Handler = (event: { senderFrame?: { url: string } }, payload?: unknown) => unknown

class FakeIpcMain {
  readonly handlers = new Map<string, Handler>()
  handle(channel: string, handler: Handler): void {
    if (this.handlers.has(channel)) throw new Error('duplicate')
    this.handlers.set(channel, handler)
  }
}

describe('Language Settings V2 Phase 3: typed IPC and composition', () => {
  it('registers each V2 channel once and rejects duplicate registration without replacing handlers', () => {
    const ipc = new FakeIpcMain()
    const service = new LanguagePreferencesService({ store: new FakeRepository(), preferredSystemLanguages: [] })
    expect(registerLanguagePreferencesIpc(ipc, service)).toEqual({ ok: true })
    const before = [...ipc.handlers]
    expect(registerLanguagePreferencesIpc(ipc, service)).toEqual({ ok: false, reason: 'already_registered' })
    expect([...ipc.handlers]).toEqual(before)
    expect([...ipc.handlers.keys()].sort()).toEqual([
      IPC.R2M.LANGUAGE_PREFERENCES_COMMAND,
      IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET
    ].sort())
  })

  it('returns typed errors for invalid sender and payload instead of throwing or hanging', async () => {
    const ipc = new FakeIpcMain()
    const service = new LanguagePreferencesService({ store: new FakeRepository(), preferredSystemLanguages: [] })
    registerLanguagePreferencesIpc(ipc, service)
    await service.hydrate()
    const command = ipc.handlers.get(IPC.R2M.LANGUAGE_PREFERENCES_COMMAND)!
    const snapshot = ipc.handlers.get(IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET)!

    await expect(command({ senderFrame: { url: 'https://attacker.invalid/' } }, {})).resolves.toEqual({
      ok: false, reason: 'invalid_sender'
    })
    await expect(command({ senderFrame: { url: 'file:///app/renderer/index.html' } }, { kind: 'bad' })).resolves.toMatchObject({
      ok: false, reason: 'invalid_command'
    })
    await expect(snapshot({ senderFrame: { url: 'file:///app/renderer/index.html' } }, { unexpected: true })).resolves.toEqual({
      ok: false, reason: 'invalid_query'
    })
    await expect(snapshot({ senderFrame: { url: 'file:///app/renderer/index.html' } })).resolves.toEqual({
      ok: true, snapshot: ready()
    })
    await expect(command(
      { senderFrame: { url: 'http://127.0.0.1:5173/' } },
      { kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 1 }
    )).resolves.toMatchObject({ ok: true, snapshot: { preferences: { otherLanguage: 'ko' } } })
    await expect(snapshot({ senderFrame: { url: 'file:///app/renderer/index.html' } })).resolves.toMatchObject({
      ok: true,
      snapshot: { preferences: { revision: 2, selfLanguage: 'ja', otherLanguage: 'ko' } }
    })
  })

  it('wires one main service/store after whenReady and never uses getLocale for V2 initialization', async () => {
    const source = readCompositionRoot()
    const serviceSource = await readFile(join(process.cwd(), 'src/main/language/LanguagePreferencesService.ts'), 'utf8')
    expect(source.match(/new LanguagePreferencesService\(/gu)).toHaveLength(1)
    expect(source.match(/new LanguagePreferencesStore\(/gu)).toHaveLength(1)
    expect(source.match(/getPreferredSystemLanguages\(\)/gu)).toHaveLength(1)
    expect(source.indexOf('app.whenReady().then')).toBeLessThan(source.indexOf('getPreferredSystemLanguages()'))
    expect(source).toContain('registerLanguagePreferencesIpc(ipcMain, languagePreferences)')
    expect(source).toContain('requestRuntimePairTransition: (pair, preferencesRevision) => {')
    expect(source).toContain('if (!listen?.getStatus().listening || !languageRuntime) return')
    expect(source).toContain('languageRuntime.changeSavedPair({')
    expect(source).toContain('myLanguage: pair.selfLanguage')
    expect(source).toContain('meetingLanguage: pair.otherLanguage')
    expect(source).not.toContain('await languageRuntime.change(command)')
    expect(serviceSource).not.toMatch(/console\.|getLocale\(|getPreferredSystemLanguages\(|writeFile|readFile/u)
    expect(source).not.toMatch(/new LanguagePreferencesStore\([^)]*\)[\s\S]*new LanguagePreferencesStore\(/u)

    const mainFiles: string[] = []
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) await visit(path)
        else if (entry.isFile() && path.endsWith('.ts')) mainFiles.push(path)
      }
    }
    await visit(join(process.cwd(), 'src/main'))
    const writerSites = (await Promise.all(mainFiles.map((path) => readFile(path, 'utf8'))))
      .flatMap((content, index) => content.includes('new LanguagePreferencesStore(') ? [mainFiles[index]] : [])
    expect(writerSites).toEqual([compositionRootFile('src/main/runtime/UiIpcRegistry.ts')])
  })

  it('exposes the same typed 10 second V2 API from the shared preload and not from edition modules', async () => {
    const shared = await readFile(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    const personal = await readFile(join(process.cwd(), 'src/preload/personal/edition.ts'), 'utf8')
    const commercial = await readFile(join(process.cwd(), 'src/preload/commercial/edition.ts'), 'utf8')
    for (const name of ['languagePreferencesSnapshot', 'languagePreferencesCommand']) {
      expect(shared).toContain(name)
      expect(personal).not.toContain(name)
      expect(commercial).not.toContain(name)
    }
    expect(shared).toContain('LANGUAGE_PREFERENCES_IPC_TIMEOUT_MS = 10_000')
    expect(shared).toContain('IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET')
    expect(shared).toContain('IPC.R2M.LANGUAGE_PREFERENCES_COMMAND')
  })
})

describe('S46: 同一言語ペア(議事録モード)', () => {
  it.each([
    ['same-language', 'ja' as const],
    ['missing-other', null]
  ])('%sの保存をactive runtime反映callbackへも渡す', async (_label, otherLanguage) => {
    const transition = vi.fn()
    const store = new FakeRepository()
    const service = new LanguagePreferencesService({
      store,
      preferredSystemLanguages: [],
      requestRuntimePairTransition: transition
    })
    await service.hydrate()

    const result = await service.execute({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage, expectedRevision: 1
    })
    expect(result.ok).toBe(true)
    expect(result.snapshot!.preferences.selfLanguage).toBe('ja')
    expect(result.snapshot!.preferences.otherLanguage).toBe(otherLanguage)
    expect(transition).toHaveBeenCalledWith({
      selfLanguage: 'ja',
      otherLanguage
    }, result.snapshot!.preferences.revision)
  })
})
