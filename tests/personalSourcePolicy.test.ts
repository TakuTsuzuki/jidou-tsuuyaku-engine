import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  classifyPersonalSourcePath,
  classifyDownstreamChange,
  createPersonalPackage,
  validatePersonalExportPaths
} from '../scripts/personal-source/policy.mjs'

describe('Personal source export boundary', () => {
  it('exports shared and Personal sources but never Commercial implementations', () => {
    expect(classifyPersonalSourcePath('src/main/index.ts')).toEqual({ export: true, reason: 'source' })
    expect(classifyPersonalSourcePath('src/main/personal/edition.ts')).toEqual({ export: true, reason: 'source' })
    expect(classifyPersonalSourcePath('src/main/commercial/edition.ts')).toEqual({ export: false, reason: 'commercial-exclusive' })
    expect(classifyPersonalSourcePath('src/preload/commercial/edition.ts')).toEqual({ export: false, reason: 'commercial-exclusive' })
    expect(classifyPersonalSourcePath('src/renderer/src/commercial/account.tsx')).toEqual({ export: false, reason: 'commercial-exclusive' })
  })

  it('exports the complete Apple STT and AEC native build closure', () => {
    const required = [
      'scripts/build-native-audio-aec.mjs',
      'scripts/build-native-stt-apple.mjs',
      'scripts/rebuild-native-audio-aec.mjs',
      'scripts/stt-apple.swift',
      'scripts/tooling/audio-aec/meson',
      'native/audio-aec/ABSEIL_LICENSE',
      'native/audio-aec/Cargo.lock',
      'native/audio-aec/Cargo.toml',
      'native/audio-aec/LICENSE',
      'native/audio-aec/THIRD_PARTY_NOTICES.txt',
      'native/audio-aec/prebuilt/macos-arm64/audio-aec',
      'native/audio-aec/prebuilt/macos-arm64/build-receipt.json',
      'native/audio-aec/prebuilt/macos-arm64/manifest.json',
      'native/audio-aec/src/main.rs',
      'native/audio-aec/vendor/meson-package-cache/abseil-cpp-20240722.0.tar.gz',
      'native/audio-aec/vendor/meson-package-cache/abseil-cpp_20240722.0-3_patch.zip'
    ]
    for (const path of required) expect(classifyPersonalSourcePath(path).export, path).toBe(true)
    const repositoryRoot = resolve(import.meta.dirname, '..')
    for (const path of required.filter((candidate) => candidate.includes('/vendor/'))) {
      const ignored = spawnSync('/usr/bin/git', ['check-ignore', '--no-index', '-q', path], {
        cwd: repositoryRoot
      })
      expect(ignored.status, `${path} must survive a downstream git add`).toBe(1)
    }
    expect(classifyPersonalSourcePath('native/audio-aec/target/release/audio-aec').export).toBe(false)
    expect(classifyPersonalSourcePath('native/future-private/input.bin').export).toBe(false)
  })

  it('does not export operational evidence, credentials, internal plans, or unknown top-level files', () => {
    expect(classifyPersonalSourcePath('.env.commercial.example').export).toBe(false)
    expect(classifyPersonalSourcePath('test-results/commercial-staging/result.json').export).toBe(false)
    expect(classifyPersonalSourcePath('docs/runlogs/RUNLOG-T99.md').export).toBe(false)
    expect(classifyPersonalSourcePath('scripts/artifact-factory.mjs').export).toBe(false)
    expect(classifyPersonalSourcePath('.githooks/pre-push').export).toBe(true)
    expect(classifyPersonalSourcePath('scripts/install-git-hooks.mjs').export).toBe(true)
    expect(classifyPersonalSourcePath('tests/helpers/listenSttMock.ts').export).toBe(true)
    expect(classifyPersonalSourcePath('tests/helpers/compositionRoot.ts').export).toBe(true)
    expect(classifyPersonalSourcePath('tests/meetingActivity.test.ts').export).toBe(true)
    expect(classifyPersonalSourcePath('tests/helpers/commercialAccountMock.ts').export).toBe(false)
    expect(classifyPersonalSourcePath('confidential/new-plan.md').export).toBe(false)
    expect(classifyPersonalSourcePath('future-secret.txt').export).toBe(false)
  })

  it('grants the secret scanner read-only access to pull request commits', () => {
    const workflow = readFileSync(
      resolve(import.meta.dirname, '../scripts/personal-source/templates/ci.yml'),
      'utf8'
    )
    expect(workflow).toContain('permissions:\n  contents: read\n  pull-requests: read')
  })

  it('rejects path traversal and a semantically forbidden path even when the rest of the snapshot is valid', () => {
    expect(() => validatePersonalExportPaths(['src/main/index.ts', '../outside'])).toThrow('unsafe export path')
    expect(() => validatePersonalExportPaths(['src/main/index.ts', 'src/main/commercial/types.ts'])).toThrow('forbidden export path')
  })

  it('creates a fixed Personal package without Commercial build or artifact commands', () => {
    const generated = createPersonalPackage({
      name: 'internal',
      private: true,
      scripts: {
        dev: 'electron-vite dev',
        build: 'JIDO_EDITION=personal electron-vite build',
        'build:commercial': 'secret-commercial-command',
        'artifact:commercial-live': 'secret-release-command',
        test: 'vitest run'
      },
      dependencies: { react: '1.0.0' },
      devDependencies: { vitest: '1.0.0' }
    })

    expect(generated.name).toBe('jidou-tsuuyaku-personal')
    expect(generated.private).toBe(true)
    expect(generated.scripts).toMatchObject({
      dev: 'JIDO_EDITION=personal electron-vite dev',
      build: 'JIDO_EDITION=personal electron-vite build',
      'check:personal-boundary': 'node scripts/check-personal-source-boundary.mjs'
    })
    expect(generated.scripts.prepare).toBe('node scripts/install-git-hooks.mjs')
    expect(generated.scripts.test).toContain('tests/personalBillingEdition.test.ts')
    expect(generated.scripts.test).not.toContain('commercial')
    expect(Object.keys(generated.scripts)).not.toContain('build:commercial')
    expect(JSON.stringify(generated)).not.toContain('secret-commercial-command')
    expect(JSON.stringify(generated)).not.toContain('secret-release-command')
  })

  it('routes downstream changes for AI-assisted reverse import', () => {
    expect(classifyDownstreamChange('src/shared/processingState.ts')).toBe('shared-candidate')
    expect(classifyDownstreamChange('src/main/personal/edition.ts')).toBe('personal-only')
    expect(classifyDownstreamChange('package.json')).toBe('boundary-risk')
    expect(classifyDownstreamChange('../escape')).toBe('boundary-risk')
  })
})
