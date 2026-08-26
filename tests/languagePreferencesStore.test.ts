import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanguagePreferencesStore } from '../src/main/language/LanguagePreferencesStore'
import {
  migrateLanguagePreferencesV1,
  parseLanguagePreferencesV2,
  type LanguagePreferencesV2
} from '../src/shared/languagePreferences'
import { SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'

const V2_NAME = 'language-preferences-v2.json'
const V1_NAME = 'language-settings.json'
const LEGACY_NAME = 'settings.json'

function preferences(overrides: Partial<LanguagePreferencesV2> = {}): LanguagePreferencesV2 {
  return {
    schemaVersion: 2,
    revision: 0,
    selfLanguage: 'ja',
    otherLanguage: 'en',
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null,
    ...overrides
  }
}

async function directory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'language-preferences-v2-'))
}

async function readV2(dir: string): Promise<{ bytes: Buffer; parsed: LanguagePreferencesV2 }> {
  const bytes = await readFile(join(dir, V2_NAME))
  const result = parseLanguagePreferencesV2(JSON.parse(bytes.toString('utf8')))
  if (!result.ok) throw new Error(result.reason)
  return { bytes, parsed: result.preferences }
}

describe('Language Settings V2 Phase 2: load priority and pure migration input', () => {
  it('returns a fresh candidate without writing when all files are absent', async () => {
    const dir = await directory()
    const store = new LanguagePreferencesStore(dir)
    expect(await store.load()).toEqual({ kind: 'fresh_candidate' })
    expect(await readdir(dir)).toEqual([])

    expect(migrateLanguagePreferencesV1({
      languageSettings: null,
      legacySettings: null,
      preferredSystemLanguages: ['ja-JP'],
      selectableLanguages: SELECTABLE_LANGUAGE_IDS,
      v1MtimeAtMigration: null
    })).toMatchObject({ preferences: { revision: 0, selfLanguage: 'ja', otherLanguage: 'en' } })
    expect(await readdir(dir)).toEqual([])
  })

  it('loads valid V2 first and does not consult malformed V1 paths', async () => {
    const dir = await directory()
    await writeFile(join(dir, V2_NAME), JSON.stringify(preferences({ revision: 3 })))
    await writeFile(join(dir, V1_NAME), '{broken')
    await writeFile(join(dir, LEGACY_NAME), '{broken')
    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'ready',
      preferences: preferences({ revision: 3 })
    })
  })

  it('returns both V1 inputs but marks language-settings.json as the selected mtime source', async () => {
    const dir = await directory()
    const v1 = { languageProfile: { primaryLanguage: 'ja', defaultMeetingLanguage: 'ko' } }
    const legacy = { myLang: 'en', meetingLang: 'zh' }
    await writeFile(join(dir, V1_NAME), JSON.stringify(v1))
    await writeFile(join(dir, LEGACY_NAME), JSON.stringify(legacy))
    await utimes(join(dir, V1_NAME), 1000, 1000)
    await utimes(join(dir, LEGACY_NAME), 2000, 2000)
    const result = await new LanguagePreferencesStore(dir).load()
    expect(result).toMatchObject({
      kind: 'migration_candidate',
      languageSettings: v1,
      legacySettings: legacy
    })
    if (result.kind !== 'migration_candidate') throw new Error('expected migration candidate')
    expect(result.v1MtimeAtMigration).toBe((await stat(join(dir, V1_NAME))).mtimeMs)
  })

  it('uses settings.json as the migration source only when profile V1 has no pair', async () => {
    const dir = await directory()
    await writeFile(join(dir, V1_NAME), JSON.stringify({ schemaVersion: 1, unrelated: true }))
    const legacy = { myLang: 'en', meetingLang: 'ja' }
    await writeFile(join(dir, LEGACY_NAME), JSON.stringify(legacy))
    const result = await new LanguagePreferencesStore(dir).load()
    expect(result).toMatchObject({ kind: 'migration_candidate', legacySettings: legacy })
    if (result.kind !== 'migration_candidate') throw new Error('expected migration candidate')
    expect(result.v1MtimeAtMigration).toBe((await stat(join(dir, LEGACY_NAME))).mtimeMs)
  })

  it('keeps detecting a true V1 trace from language-settings.json', async () => {
    const dir = await directory()
    const path = join(dir, V1_NAME)
    await writeFile(path, JSON.stringify({ languageProfile: { primaryLanguage: 'ko' } }))
    await utimes(path, 2000, 2000)

    await expect(new LanguagePreferencesStore(dir).latestV1Mtime()).resolves.toBe(
      (await stat(path)).mtimeMs
    )
  })

  it('keeps malformed and future V2 bytes untouched', async () => {
    const dir = await directory()
    const path = join(dir, V2_NAME)
    await writeFile(path, '{broken-v2')
    const before = await readFile(path)
    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'read_error',
      reason: 'parse_error'
    })
    expect(await readFile(path)).toEqual(before)

    const future = Buffer.from('{"schemaVersion":3,"opaque":"keep"}\n')
    await writeFile(path, future)
    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'future_version',
      foundVersion: 3
    })
    expect(await readFile(path)).toEqual(future)
  })

  it('fails closed on V2 I/O errors without falling back or writing any file', async () => {
    const dir = await directory()
    const v2Path = join(dir, V2_NAME)
    const v1 = Buffer.from('{"languageProfile":{"primaryLanguage":"ja","defaultMeetingLanguage":"en"}}\n')
    const legacy = Buffer.from('{"myLang":"ja","meetingLang":"en"}\n')
    await mkdir(v2Path)
    await writeFile(join(dir, V1_NAME), v1)
    await writeFile(join(dir, LEGACY_NAME), legacy)
    const beforeEntries = (await readdir(dir)).sort()

    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'read_error',
      reason: 'io_error'
    })

    expect((await readdir(dir)).sort()).toEqual(beforeEntries)
    expect((await stat(v2Path)).isDirectory()).toBe(true)
    expect(await readFile(join(dir, V1_NAME))).toEqual(v1)
    expect(await readFile(join(dir, LEGACY_NAME))).toEqual(legacy)
  })
})

describe('Language Settings V2 Phase 2: atomic save and revision CAS', () => {
  it('creates V2 only through save, increments revision, and writes canonical bytes', async () => {
    const dir = await directory()
    const store = new LanguagePreferencesStore(dir)
    await expect(store.save(preferences(), 0)).resolves.toEqual({
      ok: true,
      preferences: preferences({ revision: 1 })
    })
    const saved = await readV2(dir)
    expect(saved.parsed).toEqual(preferences({ revision: 1 }))
    expect(saved.bytes.toString('utf8')).toBe(
      '{"otherLanguage":"en","revision":1,"schemaVersion":2,"selfLanguage":"ja","selfLanguageSource":"system","v1MtimeAtMigration":null}\n'
    )
  })

  it('returns stale_revision with zero writes when expected revision does not match', async () => {
    const dir = await directory()
    const store = new LanguagePreferencesStore(dir)
    await store.save(preferences(), 0)
    const before = await readFile(join(dir, V2_NAME))
    await expect(store.save(preferences({ revision: 1, selfLanguage: 'ko' }), 0)).resolves.toEqual({
      ok: false,
      reason: 'stale_revision',
      currentRevision: 1
    })
    expect(await readFile(join(dir, V2_NAME))).toEqual(before)
  })

  it('serializes concurrent saves so exactly one same-revision command wins', async () => {
    const dir = await directory()
    const store = new LanguagePreferencesStore(dir)
    const [first, second] = await Promise.all([
      store.save(preferences({ selfLanguage: 'ja', otherLanguage: 'en' }), 0),
      store.save(preferences({ selfLanguage: 'ko', otherLanguage: 'en' }), 0)
    ])
    expect([first, second].filter((result) => result.ok)).toHaveLength(1)
    expect([first, second].filter((result) => !result.ok && result.reason === 'stale_revision')).toHaveLength(1)
    const persisted = (await readV2(dir)).parsed
    expect(persisted.revision).toBe(1)
    expect(['ja', 'ko']).toContain(persisted.selfLanguage)
  })

  it('recovers only the old valid file before rename or the new valid file after rename', async () => {
    const dir = await directory()
    await writeFile(join(dir, V2_NAME), JSON.stringify(preferences({ revision: 4 })))
    await writeFile(join(dir, '.language-preferences-v2.crash.tmp'), JSON.stringify(preferences({ revision: 5 })))
    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'ready',
      preferences: preferences({ revision: 4 })
    })
    await writeFile(join(dir, V2_NAME), JSON.stringify(preferences({ revision: 5, selfLanguage: 'ko' })))
    await expect(new LanguagePreferencesStore(dir).load()).resolves.toEqual({
      kind: 'ready',
      preferences: preferences({ revision: 5, selfLanguage: 'ko' })
    })
  })

  it('repairs a malformed V2 by quarantining exact bytes and resetting revision to one', async () => {
    const dir = await directory()
    const path = join(dir, V2_NAME)
    const corrupt = Buffer.from('{broken-v2')
    await writeFile(path, corrupt)
    const store = new LanguagePreferencesStore(dir, { now: () => 1234567890 })
    await expect(store.save(preferences({ revision: 99, selfLanguage: 'ko' }), 99)).resolves.toEqual({
      ok: true,
      preferences: preferences({ revision: 1, selfLanguage: 'ko' })
    })
    expect(await readFile(`${path}.corrupt-1234567890`)).toEqual(corrupt)
    expect((await readV2(dir)).parsed).toEqual(preferences({ revision: 1, selfLanguage: 'ko' }))
  })

  it('never overwrites a future V2 schema', async () => {
    const dir = await directory()
    const path = join(dir, V2_NAME)
    const future = Buffer.from('{"schemaVersion":3,"opaque":"keep"}\n')
    await writeFile(path, future)
    await expect(new LanguagePreferencesStore(dir).save(preferences(), 0)).resolves.toEqual({
      ok: false,
      reason: 'future_version',
      currentRevision: null
    })
    expect(await readFile(path)).toEqual(future)
  })

  it('never changes or deletes either V1 input while loading or saving V2', async () => {
    const dir = await directory()
    const v1 = Buffer.from('{"languageProfile":{"primaryLanguage":"ja","defaultMeetingLanguage":"en"}}\n')
    const legacy = Buffer.from('{"myLang":"ja","meetingLang":"en","otherSetting":true}\n')
    await writeFile(join(dir, V1_NAME), v1)
    await writeFile(join(dir, LEGACY_NAME), legacy)
    const store = new LanguagePreferencesStore(dir)
    await store.load()
    await store.save(preferences({ v1MtimeAtMigration: 123 }), 0)
    expect(await readFile(join(dir, V1_NAME))).toEqual(v1)
    expect(await readFile(join(dir, LEGACY_NAME))).toEqual(legacy)
  })
})
