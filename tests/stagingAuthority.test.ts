import { describe, expect, it } from 'vitest'
import { resolveCommercialRuntimeConfig, createCommercialRuntimeConfigResource, resolveCommercialRuntimeConfigWithPackagedFallback } from '../src/main/commercial/config'
import { stagingAuthorityFixture, stagingOrigin, stagingRelay } from './helpers/stagingAuthorityFixture'

const resolveFixture = (fixture: ReturnType<typeof stagingAuthorityFixture>) => {
  const { env, read } = fixture.fixed()
  return resolveCommercialRuntimeConfig(env, read)
}
describe('S37-U5 dedicated staging authority', () => {
  it('requires independent byte hashes and returns honest staging identity', () => {
    const fixture = stagingAuthorityFixture()
    expect(resolveFixture(fixture)).toMatchObject({ environment: 'staging', dependencyReleaseTargetId: 'commercial-staging-initial',
      apiUrl: stagingOrigin, relayUrl: stagingRelay, billing: { mode: 'test' } })
    const { env, read } = fixture.fixed()
    expect(resolveCommercialRuntimeConfig({ ...env, JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: '0'.repeat(64) }, read)).toBeNull()
    // Local staging must not silently become a distributable live resource.
    expect(createCommercialRuntimeConfigResource(env, read)).toBeNull()
    const forgedResource = Buffer.from(JSON.stringify({ schemaVersion: '1.0.0', releaseTargetId: 'commercial-100',
      rootAuthoritySha256: env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256,
      rootAuthorityBase64: read(env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH).toString('base64'),
      serverAuthoritySha256: env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256,
      serverAuthorityBase64: read(env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH).toString('base64'),
      supabasePublishableKey: env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY,
      billingAppToken: env.JIDO_COMMERCIAL_BILLING_APP_TOKEN, relayUrl: env.JIDO_COMMERCIAL_RELAY_URL }))
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, '/resource.json', () => forgedResource)).toBeNull()

  })
  it.each([
    ['missing token', f => { delete f.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN }],
    ['live token', f => { f.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN = f.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN.replace('pk_test_', 'pk_live_') }],
    ['missing relay', f => { delete f.env.JIDO_COMMERCIAL_RELAY_URL }],
    ['relay not listed even when api origin matches', f => { f.env.JIDO_COMMERCIAL_RELAY_URL = stagingOrigin }],
    ['relay port', f => { f.env.JIDO_COMMERCIAL_RELAY_URL += ':444' }],
    ['auth origin mismatch', f => { f.root.commercialStaging.supabaseOrigin = f.server.supabaseOrigin = 'https://zyxwvutsrqponmlkjihgfe.supabase.co' }],
    ['server live', f => { f.server.endpointClass = 'live' }],
    ['root live', f => { f.root.commercialStaging.endpointClass = 'live' }],
    ['live root section with staging server', f => {
      f.root.commercialLive = { ...f.root.commercialStaging, endpointClass: 'live', stripeMode: 'live',
        releaseTargetId: 'commercial-live-initial', dependencyProfileSemanticLabel: 'commercial-sandbox-initial' }
      delete f.root.commercialStaging
    }],
    ['key hash mismatch', f => { f.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY += '_drift' }],
    ['token payload stripe live', f => {
      const token = JSON.parse(Buffer.from(f.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN.slice(16), 'base64url').toString())
      token.mode = 'live'
      f.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN = 'billing_pk_test_' + Buffer.from(JSON.stringify(token)).toString('base64url')
    }],
    ['root stripe live', f => { f.root.commercialStaging.stripeMode = 'live' }],
    ['server stripe live', f => { f.server.stripeMode = 'live' }],
    ['server stripe absent', f => { delete f.server.stripeMode }],
    ['live release id', f => { f.root.commercialStaging.releaseTargetId = f.server.releaseTargetId = 'commercial-live-initial' }],
    ['both root authorities', f => { f.root.commercialLive = { ...f.root.commercialStaging, endpointClass: 'live' } }],
    ['old platform api', f => { f.root.commercialStaging.apiOrigin = f.server.apiOrigin = 'https://old-api.example.invalid' }]
  ] as Array<[string, (fixture: any) => void]>)('rejects %s', (_name, mutate) => {
    const fixture = stagingAuthorityFixture(); mutate(fixture)
    expect(resolveFixture(fixture)).toBeNull()
  })
})

// Run the actual CLI with synthetic public values; it must never print the keys/token.
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256, stagingKey } from './helpers/stagingAuthorityFixture'
it('S37-U5 materializes fresh git-ignored files and a sourceable launch environment without exposing values', () => {
  const fixture = stagingAuthorityFixture()
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/materialize-staging-authority.ts',
    `--supabase-url=${stagingOrigin}`, `--supabase-key=${stagingKey}`, `--relay-url=${stagingRelay}`,
    `--billing-token=${fixture.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN}`], { cwd: resolve(__dirname, '..'), encoding: 'utf8' })
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).not.toContain(stagingKey)
  expect(run.stdout).not.toContain(fixture.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN)
  const output = run.stdout.match(/^Local staging authority: (.+)$/m)![1]
  expect(output.startsWith(resolve(__dirname, '../.local/staging-authority/run-'))).toBe(true)
  try {
    const userData = run.stdout.match(/--user-data-dir='([^']+)'/)![1]
    expect(userData.startsWith(join(tmpdir(), 'jido-staging-'))).toBe(true)
    expect(userData.endsWith('/user-data')).toBe(true)
    expect(userData.startsWith(resolve(__dirname, '..') + '/')).toBe(false)
    const hashes = JSON.parse(readFileSync(join(output, 'sha256.json'), 'utf8'))
    for (const name of ['root.json', 'server.json', 'dev.env']) expect(sha256(readFileSync(join(output, name)))).toBe(hashes[name])
    const env = { ...fixture.env, JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: join(output, 'root.json'),
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: join(output, 'server.json'),
      JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: hashes['root.json'], JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: hashes['server.json'] }
    expect(resolveCommercialRuntimeConfig(env)?.environment).toBe('staging')
    const loaded = spawnSync('/bin/zsh', ['-c', 'source "$1"; node -e \'process.stdout.write(process.env.JIDO_EDITION)\'', 'u5', join(output, 'dev.env')], { encoding: 'utf8' })
    expect(loaded.stdout).toBe('commercial')
    expect(readFileSync(resolve(__dirname, '../.gitignore'), 'utf8')).toContain('.local/')
  } finally { rmSync(output, { recursive: true, force: true }) }
  const invalid = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/materialize-staging-authority.ts',
    '--supabase-key=sb_secret_do_not_print'], { cwd: resolve(__dirname, '..'), encoding: 'utf8' })
  expect(invalid.status).not.toBe(0)
  expect(invalid.stdout + invalid.stderr).not.toContain('sb_secret_do_not_print')
})
