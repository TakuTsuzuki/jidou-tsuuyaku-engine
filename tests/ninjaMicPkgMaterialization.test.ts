import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const checker = join(root, 'scripts/check-ninjamic-pkg-lineage.mjs')
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

describe('unsigned NinjaMic.pkg clean-build lineage', () => {
  it('accepts exact local preflight bytes and rejects missing, stale, or distribution claims', () => {
    const builtPkg = resolve(root, '..', 'drivers', 'mac/build/NinjaMic.pkg')
    const disposable = mkdtempSync(join(tmpdir(), 'ninjamic-pkg-lineage-'))
    const vendor = join(disposable, 'vendor/drivers')
    mkdirSync(vendor, { recursive: true })
    const run = () => spawnSync(process.execPath, [checker, `--root=${disposable}`], { cwd: root, encoding: 'utf8' })
    try {
      expect(run().status).not.toBe(0)
      copyFileSync(builtPkg, join(vendor, 'NinjaMic.pkg'))
      const pkg = readFileSync(join(vendor, 'NinjaMic.pkg'))
      const manifest = {
        schemaVersion: 1,
        artifactId: 'NinjaMic.pkg',
        sourceRepository: 'jidou-tsuuyaku-drivers',
        driversCommitSha: 'd'.repeat(40),
        packageScriptPath: 'mac/scripts/package.sh',
        packageScriptSha256: 'e'.repeat(64),
        packageSha256: sha256(pkg),
        packageSignatureStatus: 'unsigned-local-preflight',
        distributionAllowed: false
      }
      const manifestPath = join(vendor, 'NinjaMic.pkg.build.json')
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
      expect(run().status).toBe(0)
      const mutated = Buffer.from(pkg)
      mutated[mutated.length - 1] ^= 1
      writeFileSync(join(vendor, 'NinjaMic.pkg'), mutated)
      expect(run().stderr).toContain('package SHA-256 mismatch')
      writeFileSync(join(vendor, 'NinjaMic.pkg'), pkg)
      writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, distributionAllowed: true }, null, 2)}\n`)
      expect(run().stderr).toContain('manifest shape/owner mismatch')
    } finally {
      rmSync(disposable, { recursive: true, force: true })
    }
  })
})
