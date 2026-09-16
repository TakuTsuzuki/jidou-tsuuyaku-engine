import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { copyPackagedAppVerbatim } from '../scripts/e2e/copy-packaged-app'

describe('commercial-100 packaged customer journey oracle', () => {
  it('preserves relative framework symlink bytes in the isolated signed-app copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'commercial-copy-oracle-'))
    const source = join(root, 'source.app')
    const destination = join(root, 'isolated.app')
    try {
      mkdirSync(join(source, 'Contents/Frameworks/Probe.framework/Versions/A'), { recursive: true })
      writeFileSync(join(source, 'Contents/Frameworks/Probe.framework/Versions/A/Probe'), 'probe')
      symlinkSync('A', join(source, 'Contents/Frameworks/Probe.framework/Versions/Current'))
      symlinkSync(
        'Versions/Current/Probe',
        join(source, 'Contents/Frameworks/Probe.framework/Probe')
      )

      copyPackagedAppVerbatim(source, destination)

      expect(readlinkSync(join(
        destination,
        'Contents/Frameworks/Probe.framework/Versions/Current'
      ))).toBe('A')
      expect(readlinkSync(join(
        destination,
        'Contents/Frameworks/Probe.framework/Probe'
      ))).toBe('Versions/Current/Probe')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('binds the distributed app bytes to exact product identity and all customer effect entrypoints', () => {
    const source = readFileSync(resolve(
      import.meta.dirname,
      '../scripts/e2e/commercial-100-packaged-journey.ts'
    ), 'utf8')
    expect(source).toContain("releaseTargetId: 'commercial-100'")
    expect(source).toContain("dependencyReleaseTargetId: 'commercial-live-initial'")
    expect(source).toContain("contractId: 'Commercial100'")
    expect(source).toContain('RELEASE-ENVIRONMENT-0.3.json#/commercial100')
    for (const channel of [
      'commercial:login',
      'commercial:admission:redeem',
      'commercial:billing:confirm',
      'commercial:support:create',
      'commercial:account:export',
      'commercial:account:delete',
      'commercial:logout'
    ]) expect(source).toContain(channel)
    expect(source).toContain("env.JIDO_EDITION = 'commercial'")
    expect(source).toContain('commercial-runtime-config.v1.json')
    expect(source).toContain('resolveCommercialRuntimeConfigWithPackagedFallback')
    expect(source).toContain('configured packaged login did not reach the intercepted authorize URL')
    expect(source).toContain('unauthenticated packaged login is not actionable')
    expect(source).toContain('unauthenticated Commercial UI is not truthful')
    expect(source).toContain("unauthenticatedUi.state !== 'ローカル処理'")
    expect(source).toContain("unauthenticatedUi.availabilityState !== 'login-required'")
    expect(source).toContain("unauthenticatedUi.actionCount !== 1")
    expect(source).toContain("unauthenticatedUi.pillCount !== 0")
    expect(source).toContain('packaged login caused an effect before click')
    expect(source).toContain('await login.click()')
    expect(source).not.toContain('login.click({ force: true })')
    expect(source).toContain('networkEffects: 0')
    expect(source).toContain('manifest.schemaVersion !== 2')
    expect(source).not.toContain('manifest.binarySha256 !== audioPlayBinarySha256')
    expect(source).toContain("type PackagedE2ePhase = 'pre-sign-configured' | 'post-sign-release'")
    expect(source).toContain("evidenceClass: 'pre-sign-non-release'")
    expect(source).toContain("evidenceClass: 'post-sign-release-admission'")
    expect(source).toContain("'--verify', ...(deep ? ['--deep'] : []), '--strict'")
    expect(source).toContain('JIDO_EXPECTED_TEAM_ID is required and must be a 10-character Team ID')
    expect(source).toContain('packaged Developer ID requirement does not match the expected release identity')
    expect(source).toContain('certificate leaf[field.1.2.840.113635.100.6.1.13]')
    expect(source).toContain('certificate leaf[subject.OU] = ${teamId}')
    expect(source).toContain("timestamp && timestamp !== 'none'")
    expect(source).toContain("'com.takutsuzuki.jido-tsuyaku-kun'")
    expect(source).toContain('requirement.includes(`identifier "${expectedIdentifier}"`)')
    expect(source).toContain('packaged code signature is ad-hoc')
    expect(source).toContain('!appSignature.secureTimestamp || !helperSignature.secureTimestamp')
    expect(source).toContain('copyPackagedAppVerbatim(sourceAppPath, appPath)')
    expect(source).toContain('isolated packaged app bytes differ from the signed source app')
    expect(source).toContain('directoryTreeSha256(appPath) !== packaged.appDirectorySha256')
    expect(source).toContain('packaged app directory tree changed during configured login')
    expect(source).toContain("verifiedCodeSignature(appPath, true)")

    const nativeProducer = readFileSync(resolve(
      import.meta.dirname,
      '../scripts/build-native-lib.mjs'
    ), 'utf8')
    expect(nativeProducer).toContain('export const MANIFEST_SCHEMA_VERSION = 2')
    expect(nativeProducer).toContain('schemaVersion: MANIFEST_SCHEMA_VERSION')

    const runtimeConfig = readFileSync(resolve(
      import.meta.dirname,
      '../src/main/commercial/config.ts'
    ), 'utf8')
    expect(runtimeConfig).toContain('join(appRoot, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)')
    expect(runtimeConfig).not.toContain('process.resourcesPath')
  })

  it('missing/hash-mismatched packaged config is covered by an effect-zero oracle', () => {
    const runtimeTest = readFileSync(resolve(
      import.meta.dirname,
      '../tests/commercialRuntimeConfig.test.ts'
    ), 'utf8')
    expect(runtimeTest).toContain('resource欠落・root bytes hash mismatch')
    expect(runtimeTest).toContain('partialまたはmismatch時は有効なpackaged resourceへ逃げない')
  })

  it('cannot be weakened to inspect build output instead of packaged app.asar', () => {
    const source = readFileSync(resolve(
      import.meta.dirname,
      '../scripts/e2e/commercial-100-packaged-journey.ts'
    ), 'utf8')
    expect(source).toContain('Contents/Resources/app.asar')
    expect(source).toContain('infoPlist.CFBundleExecutable')
    expect(source).toContain('assertDeclaredPackagedExecutable')
    expect(source).not.toContain("basename(appPath, '.app')")
    expect(source).toContain("extractFile(asarPath, 'out/main/index.js')")
    expect(source).toContain("extractFile(asarPath, 'out/preload/index.js')")
    expect(source).toContain("manifest.edition !== 'commercial'")
    expect(source).not.toContain("join(root, 'out/main/index.js')")
  })

  it('staging preflight consumes byte-fixed commercial authority instead of a free URL env', () => {
    const source = readFileSync(resolve(
      import.meta.dirname,
      '../scripts/e2e/commercial-staging-smoke.ts'
    ), 'utf8')
    expect(source).toContain('commercialRuntimeConfig()')
    expect(source).not.toContain('JIDO_COMMERCIAL_API_URL')
    // AP-96: the live pair (prod relay) must never satisfy a *staging* smoke.
    expect(source).toContain("(runtime.environment as string) !== 'sandbox'")
    expect(source).toContain('staging smoke refuses')
  })
})
