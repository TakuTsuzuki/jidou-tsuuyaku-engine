import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('commercial-100 packaged customer journey oracle', () => {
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
    expect(source).toContain('networkEffects: 0')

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
  })
})
