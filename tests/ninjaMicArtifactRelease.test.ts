import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import release from '../src/shared/generated/ninjaMicRelease.json'

const harness = vi.hoisted(() => ({ expanded: '' }))
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (file: string, args: string[], options: unknown) => {
      if (file === '/usr/sbin/pkgutil' && args[0] === '--expand-full') {
        cpSync(harness.expanded, args[2], { recursive: true })
        return Buffer.alloc(0)
      }
      return actual.execFileSync(file, args, options as Parameters<typeof actual.execFileSync>[2])
    },
    spawnSync: () => { throw new Error('external build command reached before release verification') }
  }
})

import { executeStage, FACTORY_PROFILES } from '../scripts/artifact-factory-lib.mjs'

// The private artifact factory is deliberately outside the Personal export.
// Public package/payload verification remains in ninjaMicRelease.test.ts.
describe.skipIf(process.platform !== 'darwin')('S6-1 artifact build release gate', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    if (harness.expanded) rmSync(harness.expanded, { recursive: true, force: true })
    harness.expanded = ''
  })

  it('the real artifact build rejects a stale package with a valid hash before other commands', () => {
    const expanded = mkdtempSync(join(tmpdir(), 'ninjamic-artifact-fixture-'))
    harness.expanded = expanded
    writeFileSync(join(expanded, 'PackageInfo'), `<pkg-info identifier="${release.bundleId}" version="0.1.1" install-location="/"/>`)
    const pkg = join(expanded, 'fixture.pkg')
    writeFileSync(pkg, 'synthetic package bytes')
    vi.stubEnv('NINJAMIC_RESULT_PATH', join(expanded, 'result.json'))
    expect(() => executeStage({
      stage: 'build', profile: FACTORY_PROFILES.personal, profileKey: 'personal', fixtureMode: false,
      value: (key: string) => key === '--embedded-pkg' ? pkg : createHash('sha256').update('synthetic package bytes').digest('hex')
    }, {})).toThrow(/differs from engine expectation/)
  })
})
