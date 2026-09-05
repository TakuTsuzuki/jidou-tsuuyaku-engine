import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCompositionRoot } from './helpers/compositionRoot'

const root = resolve(import.meta.dirname, '..')
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8')

const removedR2mChannels = [
  'LISTEN_SET_LANGS',
  'LANGUAGE_SNAPSHOT_GET',
  'LANGUAGE_CATALOG_GET',
  'LANGUAGE_COMMAND',
  'LANGUAGE_SETUP_LIFECYCLE',
  'LANGUAGE_SETUP_RESET',
  'LANGUAGE_UPDATE_CHECK',
  'LANGUAGE_CLOSE_READY',
  'LANGUAGE_QUIT_READY'
] as const

const removedM2rChannels = [
  'LANGUAGE_SNAPSHOT',
  'LANGUAGE_CLOSE_REQUEST',
  'LANGUAGE_QUIT_REQUEST'
] as const

describe('Language Settings V2 Phase 8 IPC cleanup (DEC-V2-06 / LE2E-15)', () => {
  it('removes every retired language channel from the shared registry', () => {
    const source = read('src/shared/ipc.ts')
    for (const channel of [...removedR2mChannels, ...removedM2rChannels]) {
      expect(source, channel).not.toContain(`${channel}:`)
    }

    expect(source).toContain('LANGUAGE_PREFERENCES_SNAPSHOT_GET:')
    expect(source).toContain('LANGUAGE_PREFERENCES_COMMAND:')
    expect(source).toContain('LANGUAGE_PREFERENCES_SNAPSHOT:')
    expect(source).toContain('LANGUAGE_LOCAL_READINESS:')
    expect(source).toContain('LANGUAGE_LOCAL_PREPARE:')
  })

  it('removes retired invokes and handlers while retaining the V2 and audio setup surfaces', () => {
    const preload = read('src/preload/index.ts')
    const main = readCompositionRoot()
    const currentRegistries = [
      main,
      read('src/main/language/registerLanguagePreferencesIpc.ts'),
      read('src/main/language/registerLocalTranslationReadinessIpc.ts')
    ].join('\n')

    for (const channel of removedR2mChannels) {
      expect(preload, channel).not.toContain(`IPC.R2M.${channel}`)
      expect(main, channel).not.toContain(`IPC.R2M.${channel}`)
    }
    for (const channel of removedM2rChannels) {
      expect(main, channel).not.toContain(`IPC.M2R.${channel}`)
    }

    for (const channel of [
      'LANGUAGE_PREFERENCES_SNAPSHOT_GET',
      'LANGUAGE_PREFERENCES_COMMAND',
      'LANGUAGE_LOCAL_READINESS',
      'LANGUAGE_LOCAL_PREPARE',
      'SETUP_RUN',
      'SETUP_DIAG'
    ]) {
      expect(preload, channel).toContain(`IPC.R2M.${channel}`)
      expect(currentRegistries, channel).toContain(`IPC.R2M.${channel}`)
    }
  })

  it('deletes the obsolete hydration and setup-progress runtime owners', () => {
    expect(existsSync(resolve(root, 'src/main/language/LanguageHydrator.ts'))).toBe(false)
    expect(existsSync(resolve(root, 'src/main/language/LanguageSetupProgressStore.ts'))).toBe(false)

    const mainLanguageSources = [
      readCompositionRoot(),
      read('src/main/language/LanguageBootstrap.ts')
    ].join('\n')
    expect(mainLanguageSources).not.toContain('LanguageHydrator')
    expect(mainLanguageSources).not.toContain('LanguageSetupProgressStore')
    expect(mainLanguageSources).not.toContain('startLanguageHydration')
  })
})
