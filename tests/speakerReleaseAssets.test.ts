import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const checker = join(root, 'scripts/check-speaker-release-assets.mjs')
const modelRelative = 'data/models/speaker/eres2netv2_zh.onnx'
const manifestRelative = 'data/models/speaker/eres2netv2_zh.onnx.build.json'
const expectedBytes = 71441526
const expectedSha = 'bf1a75b9930474cf3389ef415e6e5d38ca96fea4a3a00f7e301d080a58ee2239'

describe('speaker release asset', () => {
  it('build and production factory use the exact local model materializer', () => {
    expect(readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')).toContain('materialize-speaker-release-assets.mjs')
    expect(readFileSync(join(root, 'scripts/artifact-factory-lib.mjs'), 'utf8')).toContain('materialize-speaker-release-assets.mjs')
  })

  it('accepts exact authority and rejects missing, stale, or false license state', () => {
    const disposable = mkdtempSync(join(tmpdir(), 'speaker-release-asset-'))
    const model = join(disposable, modelRelative)
    const manifest = join(disposable, manifestRelative)
    const canonical = join(root, modelRelative)
    const run = () => spawnSync(process.execPath, [checker, `--root=${disposable}`], { cwd: root, encoding: 'utf8' })
    try {
      expect(run().status).not.toBe(0)
      mkdirSync(join(disposable, 'data/models/speaker'), { recursive: true })
      const bytes = readFileSync(canonical)
      expect(bytes.length).toBe(expectedBytes)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(expectedSha)
      writeFileSync(model, bytes)
      const authority = {
        schemaVersion: 1,
        artifactId: 'eres2netv2_zh.onnx',
        sourceKind: 'owner-local-canonical-blob',
        model: { byteLength: expectedBytes, sha256: expectedSha },
        technicalPackagingAllowed: true,
        distributionLicenseReview: 'PENDING_OWNER_BACKLOG'
      }
      writeFileSync(manifest, `${JSON.stringify(authority, null, 2)}\n`)
      expect(run().status).toBe(0)
      const stale = Buffer.from(bytes)
      stale[0] ^= 1
      writeFileSync(model, stale)
      expect(run().stderr).toContain('speaker model SHA-256 mismatch')
      writeFileSync(model, bytes)
      writeFileSync(manifest, `${JSON.stringify({ ...authority, distributionLicenseReview: 'APPROVED' }, null, 2)}\n`)
      expect(run().stderr).toContain('speaker model manifest authority mismatch')
    } finally {
      rmSync(disposable, { recursive: true, force: true })
    }
  })
})
