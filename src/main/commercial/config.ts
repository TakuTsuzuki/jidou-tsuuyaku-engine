import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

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
  dependencyReleaseTargetId: 'commercial-live-initial'
  contractId: 'Commercial100'
  environmentAuthorityPointer: 'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100'
  apiUrl: string
  supabaseUrl: string
  supabaseAnonKey: string
  environment: 'live'
  credentialIssuerId: string
  accountRef: string
  credentialMetadataSha256: string
  endpointMetadataSha256: string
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

interface RootLiveAuthority {
  releaseTargetId: 'commercial-live-initial'
  dependencyProfileSemanticLabel: 'commercial-sandbox-initial'
  apiOrigin: string
  supabaseOrigin: string
  endpointClass: 'live'
  credentialIssuerId: string
  providerCredentialRef: string
  operatorCredentialRef: string
  stripeMode: 'live'
  stripeAccountRef: string
  stripeCredentialRef: string
}

interface ServerLiveAuthority {
  schemaVersion: '1.0.0'
  releaseTargetId: 'commercial-live-initial'
  endpointClass: 'live'
  apiOrigin: string
  supabaseOrigin: string
  credentialIssuerId: string
  stripeAccountRef: string
  providerCredentialRef: string
  operatorCredentialRef: string
  stripeCredentialRef: string
  supabaseAnonKeySha256: string
}

type AuthorityEnv = NodeJS.ProcessEnv
type ReadBytes = (path: string) => Buffer
const SHA256 = /^[a-f0-9]{64}$/u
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
  ) as { status?: unknown; commercialLive?: Partial<RootLiveAuthority> } | null
  const server = readFixedJson(
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH,
    env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256,
    readBytes
  ) as Partial<ServerLiveAuthority> | null
  const anonKey = env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY?.trim()
  if (!root || root.status !== 'configured' || !root.commercialLive || !server || !anonKey) return null

  const live = root.commercialLive
  const apiOrigin = exactHttpsOrigin(live.apiOrigin)
  const supabaseOrigin = exactHttpsOrigin(live.supabaseOrigin)
  if (!apiOrigin || !supabaseOrigin ||
    live.releaseTargetId !== 'commercial-live-initial' ||
    live.dependencyProfileSemanticLabel !== 'commercial-sandbox-initial' ||
    live.endpointClass !== 'live' || live.stripeMode !== 'live' ||
    !nonempty(live.credentialIssuerId) || !nonempty(live.stripeAccountRef) ||
    !nonempty(live.providerCredentialRef) || !nonempty(live.operatorCredentialRef) ||
    !nonempty(live.stripeCredentialRef)) return null

  if (server.schemaVersion !== '1.0.0' ||
    server.releaseTargetId !== live.releaseTargetId || server.endpointClass !== live.endpointClass ||
    server.apiOrigin !== apiOrigin || server.supabaseOrigin !== supabaseOrigin ||
    server.credentialIssuerId !== live.credentialIssuerId || server.stripeAccountRef !== live.stripeAccountRef ||
    server.providerCredentialRef !== live.providerCredentialRef ||
    server.operatorCredentialRef !== live.operatorCredentialRef ||
    server.stripeCredentialRef !== live.stripeCredentialRef ||
    typeof server.supabaseAnonKeySha256 !== 'string' || !SHA256.test(server.supabaseAnonKeySha256) ||
    digest(Buffer.from(anonKey, 'utf8')) !== server.supabaseAnonKeySha256) return null

  return {
    releaseTargetId: COMMERCIAL_RELEASE_TARGET_ID,
    dependencyReleaseTargetId: COMMERCIAL_DEPENDENCY_RELEASE_TARGET_ID,
    contractId: COMMERCIAL_CONTRACT_ID,
    environmentAuthorityPointer: COMMERCIAL_ENVIRONMENT_AUTHORITY_POINTER,
    apiUrl: apiOrigin,
    supabaseUrl: supabaseOrigin,
    supabaseAnonKey: anonKey,
    environment: 'live',
    credentialIssuerId: live.credentialIssuerId,
    accountRef: live.stripeAccountRef,
    credentialMetadataSha256: env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256!,
    endpointMetadataSha256: env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256!
  }
}

export function commercialRuntimeConfig(): CommercialRuntimeConfig | null {
  return resolveCommercialRuntimeConfig(process.env)
}

export function commercialCallbackUrl(): string {
  return `${COMMERCIAL_AUTH_SCHEME}://${COMMERCIAL_AUTH_CALLBACK_PATH}`
}
