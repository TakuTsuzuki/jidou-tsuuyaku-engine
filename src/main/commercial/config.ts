import { parseBillingAppToken, type BillingAppConfig } from './billing/tokenConfig'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { appRoot } from '../paths'

/** B-2: owner can rename the deep-link scheme by changing this one constant. */
export const COMMERCIAL_AUTH_SCHEME = 'jidotsuyaku'
export const COMMERCIAL_AUTH_CALLBACK_PATH = 'auth/callback'
/** owner裁定(DEC-04補遺)=Google。ログイン方式を替えるときの変更点はこの定数1つ。 */
export const COMMERCIAL_AUTH_PROVIDER = 'google'

export const COMMERCIAL_CHECKOUT_ALLOWED_HOSTS = (
  process.env.JIDO_COMMERCIAL_CHECKOUT_ALLOWED_HOSTS ?? 'checkout.stripe.com'
)
  .split(',')
  .map((host) => host.trim().toLowerCase())
  .filter(Boolean)

export interface CommercialRuntimeConfig {
  releaseTargetId: 'commercial-100'
  dependencyReleaseTargetId: 'commercial-live-initial' | 'commercial-staging-initial'
  contractId: 'Commercial100'
  environmentAuthorityPointer: 'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100' | 'local-staging-authority#/commercialStaging'
  apiUrl: string
  /** Dedicated relay, selected only from the fixed authority origins. Main-only. */
  relayUrl?: string
  supabaseUrl: string
  supabaseAnonKey: string
  environment: 'live' | 'staging'
  credentialIssuerId: string
  accountRef: string
  credentialMetadataSha256: string
  endpointMetadataSha256: string
  /** U2: validated public test configuration; never supplied to renderer. */
  billing?: BillingAppConfig
  /** S67-5: extra HTTPS origins the relay `ws_url` may point at (V2 splits api and relay-api). Empty = API origin only. */
  relayOrigins: readonly string[]
}

export const COMMERCIAL_RELEASE_TARGET_ID = 'commercial-100' as const
export const COMMERCIAL_DEPENDENCY_RELEASE_TARGET_ID = 'commercial-live-initial' as const
export const COMMERCIAL_CONTRACT_ID = 'Commercial100' as const
export const COMMERCIAL_ENVIRONMENT_AUTHORITY_POINTER =
  'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100' as const

export type CommercialEnvironmentPreflight =
  | { ok: true; environment: 'live' }
  | { ok: false; code: 'EnvironmentMismatch' | 'EnvironmentMetadataMissing' }

/** Compatibility helper. Production construction additionally requires both authority byte sets below. */
export function validateCommercialEnvironmentPair(
  credential: unknown,
  endpoint: unknown
): CommercialEnvironmentPreflight {
  if (credential !== 'live' || endpoint !== 'live') {
    return {
      ok: false,
      code: credential === undefined || endpoint === undefined
        ? 'EnvironmentMetadataMissing'
        : 'EnvironmentMismatch'
    }
  }
  return { ok: true, environment: 'live' }
}

interface RootAuthority {
  releaseTargetId: 'commercial-live-initial' | 'commercial-staging-initial'
  dependencyProfileSemanticLabel: 'commercial-sandbox-initial' | 'commercial-staging-initial'
  apiOrigin: string
  supabaseOrigin: string
  endpointClass: 'live' | 'staging'
  credentialIssuerId: string
  providerCredentialRef: string
  operatorCredentialRef: string
  stripeMode: 'live' | 'test'
  stripeAccountRef: string
  stripeCredentialRef: string
}

interface ServerAuthority {
  schemaVersion: '1.0.0'
  /** Required only by the new staging projection; legacy live format is unchanged. */
  stripeMode?: 'live' | 'test'
  releaseTargetId: 'commercial-live-initial' | 'commercial-staging-initial'
  endpointClass: 'live' | 'staging'
  apiOrigin: string
  supabaseOrigin: string
  credentialIssuerId: string
  stripeAccountRef: string
  providerCredentialRef: string
  operatorCredentialRef: string
  stripeCredentialRef: string
  supabaseAnonKeySha256: string
  /** S67-5: optional; every entry must be an exact HTTPS origin or the whole authority is rejected. */
  relayOrigins?: unknown
}

type AuthorityEnv = NodeJS.ProcessEnv
type ReadBytes = (path: string) => Buffer
const SHA256 = /^[a-f0-9]{64}$/u
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]+$/u
const MAX_AUTHORITY_BYTES = 1024 * 1024
const MAX_RESOURCE_BYTES = 3 * 1024 * 1024
const AUTHORITY_ENV_KEYS = [
  'JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH',
  'JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256',
  'JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH',
  'JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256',
  'JIDO_COMMERCIAL_SUPABASE_ANON_KEY'
] as const
export const COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME = 'commercial-runtime-config.v1.json'

interface CommercialRuntimeConfigResource {
  schemaVersion: '1.0.0'
  releaseTargetId: 'commercial-100'
  rootAuthoritySha256: string
  rootAuthorityBase64: string
  serverAuthoritySha256: string
  serverAuthorityBase64: string
  supabasePublishableKey: string
  billingAppToken?: string
  relayUrl?: string
}

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const exactHttpsOrigin = (value: unknown): string | null => {
  if (!nonempty(value)) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && parsed.origin === value.replace(/\/$/u, '') ? parsed.origin : null
  } catch {
    return null
  }
}

function authorizedRelayOrigin(value: unknown, apiOrigin: string, relayOrigins: readonly string[]): string | null {
  const origin = exactHttpsOrigin(value)
  return origin && (origin === apiOrigin || relayOrigins.includes(origin)) ? origin : null
}

function readFixedJson(path: unknown, expectedSha256: unknown, readBytes: ReadBytes): unknown {
  if (!nonempty(path) || typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256)) return null
  try {
    const bytes = readBytes(path)
    if (digest(bytes) !== expectedSha256) return null
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    return null
  }
}

/**
 * Live network clients may only be constructed from a byte-fixed root release authority and
 * an independently byte-fixed server projection. Environment labels/URLs cannot assert live.
 */
export function resolveCommercialRuntimeConfig(
  env: AuthorityEnv,
  readBytes: ReadBytes = (path) => readFileSync(path)
): CommercialRuntimeConfig | null {
  const root = readFixedJson(
    env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH,
    env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256,
    readBytes
  ) as { status?: unknown; commercialLive?: Partial<RootAuthority>; commercialStaging?: Partial<RootAuthority> } | null
  const server = readFixedJson(
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH,
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256,
    readBytes
  ) as Partial<ServerAuthority> | null
  const anonKey = env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY?.trim()
  if (!root || root.status !== 'configured' || !server || !anonKey) return null
  if (root.commercialLive && root.commercialStaging) return null
  const staging = !!root.commercialStaging
  const live = staging ? root.commercialStaging : root.commercialLive
  if (!live) return null
  const apiOrigin = exactHttpsOrigin(live.apiOrigin)
  const supabaseOrigin = exactHttpsOrigin(live.supabaseOrigin)
  if (!apiOrigin || !supabaseOrigin ||
    live.releaseTargetId !== (staging ? 'commercial-staging-initial' : 'commercial-live-initial') ||
    live.dependencyProfileSemanticLabel !== (staging ? 'commercial-staging-initial' : 'commercial-sandbox-initial') ||
    live.endpointClass !== (staging ? 'staging' : 'live') || live.stripeMode !== (staging ? 'test' : 'live') ||
    (staging && (server.stripeMode !== 'test' || apiOrigin !== supabaseOrigin)) ||
    !nonempty(live.credentialIssuerId) || !nonempty(live.stripeAccountRef) ||
    !nonempty(live.providerCredentialRef) || !nonempty(live.operatorCredentialRef) ||
    !nonempty(live.stripeCredentialRef)) return null

  if (server.schemaVersion !== '1.0.0' ||
    (server.stripeMode !== undefined && server.stripeMode !== live.stripeMode) ||
    server.releaseTargetId !== live.releaseTargetId || server.endpointClass !== live.endpointClass ||
    server.apiOrigin !== apiOrigin || server.supabaseOrigin !== supabaseOrigin ||
    server.credentialIssuerId !== live.credentialIssuerId || server.stripeAccountRef !== live.stripeAccountRef ||
    server.providerCredentialRef !== live.providerCredentialRef ||
    server.operatorCredentialRef !== live.operatorCredentialRef ||
    server.stripeCredentialRef !== live.stripeCredentialRef ||
    typeof server.supabaseAnonKeySha256 !== 'string' || !SHA256.test(server.supabaseAnonKeySha256) ||
    digest(Buffer.from(anonKey, 'utf8')) !== server.supabaseAnonKeySha256) return null
  const relayOrigins = server.relayOrigins === undefined
    ? []
    : Array.isArray(server.relayOrigins) ? server.relayOrigins.map(exactHttpsOrigin) : null
  if (!relayOrigins || relayOrigins.some((origin) => origin === null)) return null

  const relayUrl = env.JIDO_COMMERCIAL_RELAY_URL === undefined ? undefined
    : authorizedRelayOrigin(env.JIDO_COMMERCIAL_RELAY_URL, apiOrigin, relayOrigins as string[])
  if (relayUrl === null) return null
  const billingToken = env.JIDO_COMMERCIAL_BILLING_APP_TOKEN
  const billing = billingToken === undefined ? undefined : parseBillingAppToken(billingToken, supabaseOrigin)
  if (billing === null) return null
  // Staging cannot fall back to an API-origin relay or the legacy platform billing.
  if (staging && (!billing || billing.appId !== 'jido' || !relayUrl || !relayOrigins.includes(relayUrl))) return null
  return {
    ...(billing ? { billing } : {}),
    ...(relayUrl ? { relayUrl } : {}),
    releaseTargetId: COMMERCIAL_RELEASE_TARGET_ID,
    dependencyReleaseTargetId: staging ? 'commercial-staging-initial' : COMMERCIAL_DEPENDENCY_RELEASE_TARGET_ID,
    contractId: COMMERCIAL_CONTRACT_ID,
    environmentAuthorityPointer: staging ? 'local-staging-authority#/commercialStaging' : COMMERCIAL_ENVIRONMENT_AUTHORITY_POINTER,
    apiUrl: apiOrigin,
    supabaseUrl: supabaseOrigin,
    supabaseAnonKey: anonKey,
    environment: staging ? 'staging' : 'live',
    credentialIssuerId: live.credentialIssuerId,
    accountRef: live.stripeAccountRef,
    credentialMetadataSha256: env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256!,
    endpointMetadataSha256: env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256!,
    relayOrigins: relayOrigins as string[]
  }
}

function readAuthorityBytes(path: unknown, expectedSha256: unknown, readBytes: ReadBytes): Buffer | null {
  if (!nonempty(path) || typeof expectedSha256 !== 'string' || !SHA256.test(expectedSha256)) return null
  try {
    const bytes = readBytes(path)
    if (bytes.length === 0 || bytes.length > MAX_AUTHORITY_BYTES || digest(bytes) !== expectedSha256) return null
    return bytes
  } catch {
    return null
  }
}

function validPublishableKey(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length <= 512 && PUBLISHABLE_KEY.test(value)
}

/**
 * Build-time boundary: validate the exact root/server authority bytes before they enter an app.
 * Paths are deliberately omitted from the resource because they are build-host details.
 */
export function createCommercialRuntimeConfigResource(
  env: AuthorityEnv,
  readBytes: ReadBytes = (path) => readFileSync(path)
): Buffer | null {
  const rootBytes = readAuthorityBytes(
    env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH,
    env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256,
    readBytes
  )
  const serverBytes = readAuthorityBytes(
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH,
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256,
    readBytes
  )
  const publishableKey = env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY
  if (!rootBytes || !serverBytes || !validPublishableKey(publishableKey)) return null

  const rootPath = env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH!
  const serverPath = env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH!
  const exactBytes = new Map([[rootPath, rootBytes], [serverPath, serverBytes]])
  if (resolveCommercialRuntimeConfig(env, (path) => {
    const bytes = exactBytes.get(path)
    if (!bytes) throw new Error('authority path escaped the fixed build-time pair')
    return bytes
  })?.environment !== 'live') return null

  const resource: CommercialRuntimeConfigResource = {
    schemaVersion: '1.0.0',
    releaseTargetId: COMMERCIAL_RELEASE_TARGET_ID,
    rootAuthoritySha256: env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256!,
    rootAuthorityBase64: rootBytes.toString('base64'),
    serverAuthoritySha256: env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256!,
    serverAuthorityBase64: serverBytes.toString('base64'),
    supabasePublishableKey: publishableKey,
    ...(env.JIDO_COMMERCIAL_RELAY_URL !== undefined ? { relayUrl: env.JIDO_COMMERCIAL_RELAY_URL } : {}),
    ...(env.JIDO_COMMERCIAL_BILLING_APP_TOKEN !== undefined ? { billingAppToken: env.JIDO_COMMERCIAL_BILLING_APP_TOKEN } : {})
  }
  return Buffer.from(JSON.stringify(resource), 'utf8')
}

function decodeCanonicalBase64(value: unknown): Buffer | null {
  if (!nonempty(value)) return null
  try {
    const bytes = Buffer.from(value, 'base64')
    if (bytes.length === 0 || bytes.length > MAX_AUTHORITY_BYTES || bytes.toString('base64') !== value) return null
    return bytes
  } catch {
    return null
  }
}

function resolvePackagedCommercialRuntimeConfig(
  resourcePath: string,
  readBytes: ReadBytes
): CommercialRuntimeConfig | null {
  try {
    const bytes = readBytes(resourcePath)
    if (bytes.length === 0 || bytes.length > MAX_RESOURCE_BYTES) return null
    const value = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const expectedKeys = [
      'releaseTargetId', 'rootAuthorityBase64', 'rootAuthoritySha256', 'schemaVersion',
      'serverAuthorityBase64', 'serverAuthoritySha256', 'supabasePublishableKey'
    ]
    if ('relayUrl' in value) expectedKeys.push('relayUrl')
    if ('billingAppToken' in value) expectedKeys.push('billingAppToken')
    if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(expectedKeys.sort())) return null
    if (value.schemaVersion !== '1.0.0' || value.releaseTargetId !== COMMERCIAL_RELEASE_TARGET_ID ||
      typeof value.rootAuthoritySha256 !== 'string' || !SHA256.test(value.rootAuthoritySha256) ||
      typeof value.serverAuthoritySha256 !== 'string' || !SHA256.test(value.serverAuthoritySha256) ||
      !validPublishableKey(value.supabasePublishableKey)) return null

    const rootBytes = decodeCanonicalBase64(value.rootAuthorityBase64)
    const serverBytes = decodeCanonicalBase64(value.serverAuthorityBase64)
    if (!rootBytes || !serverBytes || digest(rootBytes) !== value.rootAuthoritySha256 ||
      digest(serverBytes) !== value.serverAuthoritySha256) return null

    const rootPath = 'packaged://root-authority'
    const serverPath = 'packaged://server-authority'
    const fixedBytes = new Map([[rootPath, rootBytes], [serverPath, serverBytes]])
    return resolveCommercialRuntimeConfig({
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath,
      JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: value.rootAuthoritySha256,
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath,
      JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: value.serverAuthoritySha256,
      ...(value.billingAppToken !== undefined ? { JIDO_COMMERCIAL_BILLING_APP_TOKEN: value.billingAppToken as string } : {}),
      ...(value.relayUrl !== undefined ? { JIDO_COMMERCIAL_RELAY_URL: value.relayUrl as string } : {}),
      JIDO_COMMERCIAL_SUPABASE_ANON_KEY: value.supabasePublishableKey
    }, (path) => {
      const authorityBytes = fixedBytes.get(path)
      if (!authorityBytes) throw new Error('packaged authority path escaped the fixed pair')
      return authorityBytes
    })
  } catch {
    return null
  }
}

/** Explicit env is an all-or-none override. A partial/drifted override never falls back silently. */
export function resolveCommercialRuntimeConfigWithPackagedFallback(
  env: AuthorityEnv,
  resourcePath: string,
  readBytes: ReadBytes = (path) => readFileSync(path)
): CommercialRuntimeConfig | null {
  if (AUTHORITY_ENV_KEYS.some((key) => Object.prototype.hasOwnProperty.call(env, key))) {
    return resolveCommercialRuntimeConfig(env, readBytes)
  }
  let config = resolvePackagedCommercialRuntimeConfig(resourcePath, readBytes)
  if (config?.environment === 'staging') return null
  if (config && env.JIDO_COMMERCIAL_RELAY_URL !== undefined) {
    const relayUrl = authorizedRelayOrigin(env.JIDO_COMMERCIAL_RELAY_URL, config.apiUrl, config.relayOrigins)
    if (!relayUrl) return null
    config = { ...config, relayUrl }
  }
  if (!config || env.JIDO_COMMERCIAL_BILLING_APP_TOKEN === undefined) return config
  const billing = parseBillingAppToken(env.JIDO_COMMERCIAL_BILLING_APP_TOKEN, config.supabaseUrl)
  return billing ? { ...config, billing } : null
}

export function commercialRuntimeConfig(): CommercialRuntimeConfig | null {
  return resolveCommercialRuntimeConfigWithPackagedFallback(
    process.env,
    join(appRoot, COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME)
  )
}

export function commercialCallbackUrl(): string {
  return `${COMMERCIAL_AUTH_SCHEME}://${COMMERCIAL_AUTH_CALLBACK_PATH}`
}
