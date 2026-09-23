import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME,
  createCommercialRuntimeConfigResource,
  resolveCommercialRuntimeConfigWithPackagedFallback
} from '../src/main/commercial/config'

const sha256 = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')
const publishableKey = 'sb_publishable_fixture_public_key'

function writeJson(path: string, value: unknown): string {
  const bytes = JSON.stringify(value)
  writeFileSync(path, bytes)
  return sha256(bytes)
}

function authorityFixture(
  directory: string,
  options: { status?: 'configured' | 'unconfigured'; apiOrigin?: string; supabaseOrigin?: string; key?: string; relayOrigins?: unknown } = {}
): NodeJS.ProcessEnv {
  const apiOrigin = options.apiOrigin ?? 'https://api.example.invalid'
  const key = options.key ?? publishableKey
  const rootPath = join(directory, `root-${Buffer.from(apiOrigin).toString('hex')}.json`)
  const serverPath = join(directory, `server-${Buffer.from(apiOrigin).toString('hex')}.json`)
  const common = {
    releaseTargetId: 'commercial-live-initial', endpointClass: 'live', apiOrigin,
    supabaseOrigin: options.supabaseOrigin ?? 'https://project.supabase.invalid', credentialIssuerId: 'issuer-fixture',
    stripeAccountRef: 'account-fixture', providerCredentialRef: 'provider-ref',
    operatorCredentialRef: 'operator-ref', stripeCredentialRef: 'stripe-ref'
  }
  const status = options.status ?? 'configured'
  const rootSha = writeJson(rootPath, status === 'configured'
    ? {
        status,
        commercialLive: {
          ...common, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live'
        }
      }
    : { status, commercialLive: null })
  const serverSha = writeJson(serverPath, {
    schemaVersion: '1.0.0', ...common, supabaseAnonKeySha256: sha256(key),
    ...(options.relayOrigins === undefined ? {} : { relayOrigins: options.relayOrigins })
  })
  return {
    JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath,
    JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: rootSha,
    JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath,
    JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: serverSha,
    JIDO_COMMERCIAL_SUPABASE_ANON_KEY: key
  }
}

describe('S37-7 packaged Commercial runtime config', () => {
  const directories: string[] = []
  const freshDirectory = (): string => {
    const directory = mkdtempSync(join(tmpdir(), 'jido-commercial-runtime-config-'))
    directories.push(directory)
    return directory
  }

  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  it('S38-U2 packages the public test token, binds Auth project, and rejects invalid env overrides', () => {
    const dir = freshDirectory(), origin = 'https://abcdefghijklmnopqrst.supabase.co'
    const env = authorityFixture(dir, { supabaseOrigin: origin })
    const token = (mode = 'test', authUrl = origin) => 'billing_pk_test_' + Buffer.from(JSON.stringify({
      version: 1, mode, appId: 'jido', authUrl, apiUrl: authUrl + '/functions/v1/billing', authKey: 'public'
    })).toString('base64url')
    env.JIDO_COMMERCIAL_BILLING_APP_TOKEN = token()
    const resource = createCommercialRuntimeConfigResource(env)
    expect(resource).not.toBeNull()
    const path = join(dir, 'runtime.json')
    writeFileSync(path, resource!)
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, path)?.billing?.apiUrl).toBe(origin + '/functions/v1/billing')
    for (const bad of [token('live'), token('test', 'https://zyxwvutsrqponmlkjihg.supabase.co'), 'not-a-token']) {
      expect(resolveCommercialRuntimeConfigWithPackagedFallback({ JIDO_COMMERCIAL_BILLING_APP_TOKEN: bad }, path)).toBeNull()
      expect(createCommercialRuntimeConfigResource({ ...env, JIDO_COMMERCIAL_BILLING_APP_TOKEN: bad })).toBeNull()
    }
  })

  it('S39-U3b binds dedicated relay env/resource to exact authority origins', () => {
    const dir = freshDirectory(), relayUrl = 'https://dedicated.example'
    const env = { ...authorityFixture(dir, { relayOrigins: [relayUrl] }), JIDO_COMMERCIAL_RELAY_URL: relayUrl }
    const path = join(dir, 'runtime.json')
    writeFileSync(path, createCommercialRuntimeConfigResource(env)!)
    expect(JSON.parse(readFileSync(path, 'utf8')).relayUrl).toBe(relayUrl)
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, path)?.relayUrl).toBe(relayUrl)
    for (const bad of ['http://dedicated.example', relayUrl + '.evil', relayUrl + ':444', relayUrl + '/path', 'https://user@dedicated.example', '']) {
      expect(createCommercialRuntimeConfigResource({ ...env, JIDO_COMMERCIAL_RELAY_URL: bad })).toBeNull()
      expect(resolveCommercialRuntimeConfigWithPackagedFallback({ JIDO_COMMERCIAL_RELAY_URL: bad }, path)).toBeNull()
    }
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({ JIDO_COMMERCIAL_RELAY_URL: relayUrl }, path)?.relayUrl).toBe(relayUrl)
  })

  it('envが全て無いFinder起動ではhash検証済みpackaged resourceを読む', () => {
    const directory = freshDirectory()
    const authority = authorityFixture(directory)
    const resource = createCommercialRuntimeConfigResource(authority)
    expect(resource).not.toBeNull()
    const resourcePath = join(directory, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)
    writeFileSync(resourcePath, resource!)

    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, resourcePath)).toMatchObject({
      releaseTargetId: 'commercial-100',
      apiUrl: 'https://api.example.invalid',
      supabaseUrl: 'https://project.supabase.invalid',
      supabaseAnonKey: publishableKey,
      environment: 'live'
    })
  })

  it('complete env overrideを優先し、partialまたはmismatch時は有効なpackaged resourceへ逃げない', () => {
    const directory = freshDirectory()
    const packagedAuthority = authorityFixture(directory, { apiOrigin: 'https://packaged.example.invalid' })
    const resourcePath = join(directory, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)
    writeFileSync(resourcePath, createCommercialRuntimeConfigResource(packagedAuthority)!)
    const override = authorityFixture(directory, { apiOrigin: 'https://override.example.invalid' })

    expect(resolveCommercialRuntimeConfigWithPackagedFallback(override, resourcePath)?.apiUrl)
      .toBe('https://override.example.invalid')
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: override.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH
    }, resourcePath)).toBeNull()
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({
      ...override, JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: '0'.repeat(64)
    }, resourcePath)).toBeNull()
  })

  it('resource欠落・root bytes hash mismatch・publishable key hash mismatchはnullへ閉じる', () => {
    const directory = freshDirectory()
    const authority = authorityFixture(directory)
    const resourcePath = join(directory, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, resourcePath)).toBeNull()

    const envelope = JSON.parse(createCommercialRuntimeConfigResource(authority)!.toString('utf8')) as {
      rootAuthorityBase64: string
      serverAuthorityBase64: string
      supabasePublishableKey: string
    }
    envelope.rootAuthorityBase64 = Buffer.from('{"status":"configured"}').toString('base64')
    writeFileSync(resourcePath, JSON.stringify(envelope))
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, resourcePath)).toBeNull()

    const validEnvelope = JSON.parse(createCommercialRuntimeConfigResource(authority)!.toString('utf8')) as {
      supabasePublishableKey: string
    }
    validEnvelope.supabasePublishableKey = 'sb_publishable_mutated'
    writeFileSync(resourcePath, JSON.stringify(validEnvelope))
    expect(resolveCommercialRuntimeConfigWithPackagedFallback({}, resourcePath)).toBeNull()
  })

  it('unconfigured/null root authorityとservice-role系keyはgeneratorがresourceを作らずrejectする', () => {
    const directory = freshDirectory()
    const output = join(directory, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)
    const unconfigured = authorityFixture(directory, { status: 'unconfigured' })
    const generator = resolve(__dirname, '../scripts/materialize-commercial-runtime-config.ts')
    const run = (environment: NodeJS.ProcessEnv) => spawnSync(
      resolve(__dirname, '../node_modules/.bin/tsx'),
      [generator, `--output=${output}`],
      { cwd: resolve(__dirname, '..'), env: { ...process.env, ...environment }, encoding: 'utf8' }
    )
    const missingAuthority = run(unconfigured)
    expect(missingAuthority.status).not.toBe(0)
    expect(existsSync(output)).toBe(false)

    const serviceRole = authorityFixture(directory, { key: 'service_role_fixture_secret' })
    const forbiddenKey = run(serviceRole)
    expect(forbiddenKey.status).not.toBe(0)
    expect(existsSync(output)).toBe(false)
  })
})

describe('S67-5 relay originのallowlist(V2でapiとrelay-apiが別originになる)', () => {
  const directories: string[] = []
  const freshDirectory = (): string => {
    const directory = mkdtempSync(join(tmpdir(), 'jido-commercial-relay-origins-'))
    directories.push(directory)
    return directory
  }
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })
  const resolveFrom = (env: NodeJS.ProcessEnv) => resolveCommercialRuntimeConfigWithPackagedFallback(env, join(freshDirectory(), 'absent.json'))

  it('server authorityにrelayOriginsが無ければ空(API origin固定)、あれば正確なHTTPS originだけを通す', () => {
    expect(resolveFrom(authorityFixture(freshDirectory()))).toMatchObject({ relayOrigins: [] })
    expect(resolveFrom(authorityFixture(freshDirectory(), { relayOrigins: ['https://relay.example.invalid'] })))
      .toMatchObject({ relayOrigins: ['https://relay.example.invalid'] })
    expect(resolveFrom(authorityFixture(freshDirectory(), { relayOrigins: ['http://relay.example.invalid'] }))).toBeNull()
    expect(resolveFrom(authorityFixture(freshDirectory(), { relayOrigins: ['https://relay.example.invalid/ws'] }))).toBeNull()
    expect(resolveFrom(authorityFixture(freshDirectory(), { relayOrigins: 'https://relay.example.invalid' }))).toBeNull()
  })
})
