import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import release from '../src/shared/generated/ninjaMicRelease.json'
const harness = vi.hoisted(() => ({ packages: new Map<string, string>() }))

// Package extraction is replaced by an already-expanded synthetic package.
// Actual macOS XML/plist readers and the production verifier still run.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (file: string, args: string[], options: unknown) => {
      if (file === '/usr/sbin/pkgutil' && args[0] === '--expand-full') {
        cpSync(harness.packages.get(args[1]) ?? args[1], args[2], { recursive: true })
        return Buffer.alloc(0)
      }
      return actual.execFileSync(file, args, options as Parameters<typeof actual.execFileSync>[2])
    },
    spawnSync: () => { throw new Error('external build command reached before release verification') }
  }
})

import { assertNinjaMicPackageRelease } from '../scripts/check-ninjamic-release.mjs'
import { executeStage, FACTORY_PROFILES } from '../scripts/artifact-factory-lib.mjs'

describe.skipIf(process.platform !== 'darwin')('S6-1 package, payload and engine release agreement', () => {
  const directories: string[] = []
  afterEach(() => {
    vi.unstubAllEnvs()
    harness.packages.clear()
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  function fixture(changes: { packageVersion?: string; payloadBuild?: unknown; targetVersion?: string } = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'ninjamic-release-fixture-'))
    directories.push(directory)
    writeFileSync(join(directory, 'PackageInfo'), `<pkg-info identifier="${release.bundleId}" version="${changes.packageVersion ?? release.version}" install-location="/"/>`)
    const payload = join(directory, 'Payload/Library/Audio/Plug-Ins/HAL/NinjaMic.driver/Contents')
    mkdirSync(payload, { recursive: true })
    mkdirSync(join(directory, 'Scripts'))
    const info = { CFBundleIdentifier: release.bundleId, CFBundleVersion: release.build, CFBundleShortVersionString: release.version }
    writeFileSync(join(payload, 'Info.plist'), JSON.stringify({ ...info, CFBundleVersion: changes.payloadBuild ?? release.build }))
    writeFileSync(join(directory, 'Scripts/target.plist'), JSON.stringify({ ...info, CFBundleShortVersionString: changes.targetVersion ?? release.version }))
    return directory
  }

  it('accepts exact target metadata through the actual package verifier', () => {
    expect(assertNinjaMicPackageRelease(fixture())).toEqual(release)
  })
  it.each([
    { packageVersion: '0.1.0' }, { packageVersion: '0.1.1' },
    { payloadBuild: '2' }, { payloadBuild: 3 }, { targetVersion: '0.1.1' }
  ])('rejects a stale or malformed package layer %#', changes => {
    expect(() => assertNinjaMicPackageRelease(fixture(changes))).toThrow(/differs from engine expectation/)
  })

  it('the real artifact build rejects a stale package with a valid hash before other commands', () => {
    const expanded = fixture({ packageVersion: '0.1.1' })
    const pkg = join(expanded, 'fixture.pkg')
    writeFileSync(pkg, 'synthetic package bytes')
    harness.packages.set(pkg, expanded)
    vi.stubEnv('NINJAMIC_RESULT_PATH', join(expanded, 'result.json'))
    expect(() => executeStage({
      stage: 'build', profile: FACTORY_PROFILES.personal, profileKey: 'personal', fixtureMode: false,
      value: (key: string) => key === '--embedded-pkg' ? pkg : createHash('sha256').update('synthetic package bytes').digest('hex')
    }, {})).toThrow(/differs from engine expectation/)
  })
})
