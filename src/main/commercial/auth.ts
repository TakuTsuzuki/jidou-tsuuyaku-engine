import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage, shell } from 'electron'
import {
  COMMERCIAL_AUTH_PROVIDER,
  COMMERCIAL_AUTH_SCHEME,
  commercialCallbackUrl,
  commercialRuntimeConfig,
  type CommercialRuntimeConfig
} from './config'
import type {
  CommercialAuthState,
  CommercialCatalogProduct,
  CommercialConsentRequirement,
  CommercialErrorCode,
  CommercialProfile,
  CommercialQuota,
  CommercialResult
} from './types'
import {
  PurchaseHttpError
} from './billing/purchaseCoordinator'
import { PurchaseDeviceSecretStore } from './billing/deviceSecretStore'

export { validateCheckoutUrl } from './billing/purchaseCoordinator'

export interface PkceAttempt {
  state: string
  verifier: string
}

export function createPkceAttempt(
  stateFactory = () => randomBytes(32).toString('base64url'),
  verifierFactory = () => randomBytes(64).toString('base64url')
): PkceAttempt {
  return { state: stateFactory(), verifier: verifierFactory() }
}

function challengeFor(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function validatePkceCallback(
  rawUrl: string,
  attempt: PkceAttempt
): { ok: true; code: string } | { ok: false; reason: 'invalid_callback' | 'state_mismatch' } {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'invalid_callback' }
  }
  if (
    url.protocol !== `${COMMERCIAL_AUTH_SCHEME}:` ||
    url.host !== 'auth' ||
    url.pathname !== '/callback'
  ) {
    return { ok: false, reason: 'invalid_callback' }
  }
  if (url.searchParams.get('state') !== attempt.state) return { ok: false, reason: 'state_mismatch' }
  const code = url.searchParams.get('code')
  return code ? { ok: true, code } : { ok: false, reason: 'invalid_callback' }
}

/** E-h: scheme, host and user-info are all checked rather than using a suffix/prefix match. */
/**
 * 同意文面のURL検証。serverが返した値をrendererがそのまま外部ブラウザで開くため、
 * **APIと同一origin(https・認証情報なし・既定ポート)以外は空文字へ落とす**
 * (checkout URLと同クラスの検証=CORE-0)。空文字ならUIはリンクも同意ボタンも出さない。
 */
export function validateDocumentUrl(value: unknown, apiUrl: string | undefined): string {
  if (typeof value !== 'string' || !apiUrl) return ''
  try {
    const url = new URL(value)
    const api = new URL(apiUrl)
    return url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.origin === api.origin
      ? url.toString()
      : ''
  } catch {
    return ''
  }
}

interface StoredTokens {
  access_token: string
  refresh_token: string
}

class TokenStore {
  private readonly path = join(app.getPath('userData'), 'commercial-auth.bin')

  read(): StoredTokens | null {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null
      return JSON.parse(safeStorage.decryptString(readFileSync(this.path))) as StoredTokens
    } catch {
      return null
    }
  }

  write(tokens: StoredTokens): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, safeStorage.encryptString(JSON.stringify(tokens)), { mode: 0o600 })
      return true
    } catch {
      return false
    }
  }

  clear(): void {
    try {
      unlinkSync(this.path)
    } catch {
      // A missing token file is already logged out.
    }
  }
}

class CommercialApiError extends Error {
  constructor(
    readonly code: CommercialErrorCode,
    readonly status = 503,
    readonly retryAfterSeconds?: number
  ) {
    super(code)
  }
}

const errorCode = (value: unknown): CommercialErrorCode => {
  const known = new Set<CommercialErrorCode>([
    'quota_exhausted',
    'insufficient_balance',
    'consent_required',
    'not_entitled',
    'frozen',
    'stale_token',
    'server_unavailable',
    'bad_request',
    'rate_limited',
    'not_found',
    'forbidden',
    'catalog_changed'
  ])
  return typeof value === 'string' && known.has(value as CommercialErrorCode)
    ? (value as CommercialErrorCode)
    : 'server_unavailable'
}

export class CommercialController {
  private readonly tokens = new TokenStore()
  private readonly purchaseDeviceSecret = new PurchaseDeviceSecretStore(
    join(app.getPath('userData'), 'commercial-purchase-device-secret.bin'),
    safeStorage
  )
  private attempt: PkceAttempt | null = null
  private profile: CommercialProfile | null = null
  /**
   * 01 §5: 同一購入試行の再送は同じIdempotency-Keyで既存purchase_intentの
   * checkout_urlを再現させる(応答喪失でpurchase行・Checkoutを増やさない)。
   * 成功したときだけ破棄し、失敗・応答喪失の再試行では再利用する。
   */
  constructor() {}

  install(): void {
    app.setAsDefaultProtocolClient(COMMERCIAL_AUTH_SCHEME)
  }

  authState(): CommercialAuthState {
    return { signedIn: this.tokens.read() !== null, profile: this.profile }
  }

  /** T99: relayのHTTP/WS Upgrade専用。tokenはmain内だけを通りrenderer DTOへ出ない。 */
  async relayAccessToken(forceRefresh = false): Promise<string | null> {
    const config = commercialRuntimeConfig()
    const tokens = this.tokens.read()
    if (!config || !tokens) return null
    if (!forceRefresh) return tokens.access_token
    if (!(await this.refreshTokens(config, tokens))) return null
    return this.tokens.read()?.access_token ?? null
  }

  /** Account raw identifiers never leave main or enter the purchase store key. */
  purchaseAccountBinding(): string | null {
    const token = this.tokens.read()?.access_token
    if (!token || !this.profile) return null
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        sub?: unknown
      }
      if (typeof payload.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 255) return null
      const secret = this.purchaseDeviceSecret.readOrCreate()
      if (!secret) return null
      return `acct_${createHmac('sha256', secret).update(payload.sub).digest('hex')}`
    } catch {
      return null
    }
  }

  async beginLogin(): Promise<CommercialResult> {
    const config = commercialRuntimeConfig()
    if (!config) return { ok: false, code: 'server_unavailable' }
    this.attempt = createPkceAttempt()
    const url = new URL(`${config.supabaseUrl}/auth/v1/authorize`)
    url.searchParams.set('provider', COMMERCIAL_AUTH_PROVIDER) // Supabase /authorize は provider 必須
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_to', commercialCallbackUrl())
    url.searchParams.set('code_challenge', challengeFor(this.attempt.verifier))
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('state', this.attempt.state)
    await shell.openExternal(url.toString())
    return { ok: true, value: undefined }
  }

  async handleDeepLink(rawUrl: string): Promise<CommercialResult> {
    const attempt = this.attempt
    if (!attempt) return { ok: false, code: 'stale_token' }
    const callback = validatePkceCallback(rawUrl, attempt)
    this.attempt = null // callbacks are one-time even when validation fails
    if (!callback.ok) return { ok: false, code: 'stale_token' }
    const config = commercialRuntimeConfig()
    if (!config) return { ok: false, code: 'server_unavailable' }
    try {
      const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
        method: 'POST',
        headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_code: callback.code, code_verifier: attempt.verifier })
      })
      const body = (await response.json().catch(() => ({}))) as Partial<StoredTokens> & { code?: unknown }
      if (!response.ok || !body.access_token || !body.refresh_token) throw new CommercialApiError(errorCode(body.code))
      if (!this.tokens.write({ access_token: body.access_token, refresh_token: body.refresh_token })) {
        throw new CommercialApiError('server_unavailable')
      }
      const refreshed = await this.refreshAccount()
      return refreshed.ok ? { ok: true, value: undefined } : refreshed
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async refreshAccount(): Promise<CommercialResult<CommercialAuthState>> {
    try {
      const me = await this.apiJson<Record<string, unknown>>('/api/me')
      this.profile = {
        accountState: me.account_state === 'closing' || me.account_state === 'closed' ? me.account_state : 'active',
        plan: typeof me.plan === 'string' ? me.plan : null,
        subscriptionStatus: typeof me.subscription_status === 'string' ? me.subscription_status : null,
        nextBillingAt: typeof me.next_billing_at === 'string' ? me.next_billing_at : null
      }
      return { ok: true, value: this.authState() }
    } catch (error) {
      if (this.toErrorCode(error) === 'stale_token') this.logout()
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async quota(): Promise<CommercialResult<CommercialQuota>> {
    try {
      const quota = await this.apiJson<Record<string, unknown>>('/api/quota')
      return {
        ok: true,
        value: {
          entitledNow: quota.entitled_now === true,
          blocked: quota.blocked === true,
          balanceJpy: numberValue(quota.balance_jpy),
          remainingSen: numberValue(quota.remaining_sen),
          estimatedSecondsByMode: secondsMap(quota.estimated_seconds_by_mode),
          warnLevel: warningLevel(quota.warn_level),
          computedAt: typeof quota.computed_at === 'string' ? quota.computed_at : ''
        }
      }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async catalog(): Promise<CommercialResult<CommercialCatalogProduct[]>> {
    try {
      const body = await this.apiJson<{ products?: unknown }>('/api/catalog')
      const products = Array.isArray(body.products)
        ? body.products
            .filter((product): product is Record<string, unknown> => typeof product === 'object' && product !== null)
            .filter((product) => product.kind === 'pack')
            .map((product) => ({
              kind: 'pack' as const,
              priceVersion: typeof product.price_version === 'string' ? product.price_version : '',
              amountJpy: numberValue(product.amount_jpy),
              sen: numberValue(product.sen),
              currency: 'jpy' as const
            }))
        : []
      return { ok: true, value: products }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async consents(): Promise<CommercialResult<CommercialConsentRequirement[]>> {
    try {
      const body = await this.apiJson<{ requirements?: unknown }>('/api/consents/current')
      const requirements = Array.isArray(body.requirements)
        ? body.requirements
            .filter((requirement): requirement is Record<string, unknown> => typeof requirement === 'object' && requirement !== null)
            .filter(
              (requirement): requirement is Record<string, unknown> & { kind: CommercialConsentRequirement['kind'] } =>
                requirement.kind === 'cross_border_transfer' ||
                requirement.kind === 'beta_terms' ||
                requirement.kind === 'usage_declaration'
            )
            .map((requirement) => ({
              kind: requirement.kind,
              docVersion: typeof requirement.doc_version === 'string' ? requirement.doc_version : '',
              docHash: typeof requirement.doc_hash === 'string' ? requirement.doc_hash : '',
              documentUrl: validateDocumentUrl(requirement.document_url, commercialRuntimeConfig()?.apiUrl),
              acceptedAt: typeof requirement.accepted_at === 'string' ? requirement.accepted_at : null
            }))
        : []
      return { ok: true, value: requirements }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async acceptConsents(requirements: CommercialConsentRequirement[]): Promise<CommercialResult> {
    try {
      await this.apiJson('/api/consents', {
        method: 'POST',
        body: JSON.stringify({
          acceptances: requirements.map(({ kind, docVersion, docHash }) => ({
            kind,
            doc_version: docVersion,
            doc_hash: docHash
          }))
        })
      })
      return { ok: true, value: undefined }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async purchaseCatalog(signal: AbortSignal): Promise<{ etag: string; body: unknown }> {
    const response = await this.apiResponse('/api/catalog', { signal })
    return { etag: response.headers.get('etag') ?? '', body: await response.json() as unknown }
  }

  async createPackPurchase(
    request: { idempotencyKey: string; ifMatch: string },
    signal: AbortSignal
  ): Promise<unknown> {
    try {
      const response = await this.apiResponse('/api/purchases/pack', {
        method: 'POST',
        headers: {
          'Idempotency-Key': request.idempotencyKey,
          'If-Match': request.ifMatch
        },
        body: '{}',
        signal
      })
      return await response.json() as unknown
    } catch (error) {
      if (error instanceof CommercialApiError) {
        throw new PurchaseHttpError(error.status, error.code, error.retryAfterSeconds)
      }
      throw error
    }
  }

  async purchaseStatus(purchaseAttemptId: string, signal: AbortSignal): Promise<unknown> {
    try {
      const response = await this.apiResponse(
        `/api/purchases/${encodeURIComponent(purchaseAttemptId)}`,
        { signal }
      )
      return await response.json() as unknown
    } catch (error) {
      if (error instanceof CommercialApiError) {
        throw new PurchaseHttpError(error.status, error.code, error.retryAfterSeconds)
      }
      throw error
    }
  }

  logout(): CommercialResult {
    this.tokens.clear()
    this.profile = null
    return { ok: true, value: undefined }
  }

  private async apiJson<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
    return await (await this.apiResponse(path, init, retried)).json() as T
  }

  private async apiResponse(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const config = commercialRuntimeConfig()
    const tokens = this.tokens.read()
    if (!config || !tokens) throw new CommercialApiError('stale_token')
    const response = await fetch(`${config.apiUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers
      }
    })
    if (response.ok) return response
    const body = (await response.json().catch(() => ({}))) as { code?: unknown }
    const code = errorCode(body.code)
    if (code === 'stale_token' && !retried && (await this.refreshTokens(config, tokens))) {
      return this.apiResponse(path, init, true)
    }
    const retryAfterRaw = response.headers.get('retry-after')
    const retryAfter = retryAfterRaw && /^\d+$/u.test(retryAfterRaw)
      ? Number(retryAfterRaw)
      : undefined
    throw new CommercialApiError(
      code,
      response.status,
      retryAfter !== undefined && retryAfter >= 1 && retryAfter <= 300 ? retryAfter : undefined
    )
  }

  private async refreshTokens(config: CommercialRuntimeConfig, tokens: StoredTokens): Promise<boolean> {
    try {
      const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh_token })
      })
      const body = (await response.json().catch(() => ({}))) as Partial<StoredTokens>
      return response.ok && !!body.access_token && !!body.refresh_token && this.tokens.write(body as StoredTokens)
    } catch {
      return false
    }
  }

  private toErrorCode(error: unknown): CommercialErrorCode {
    return error instanceof CommercialApiError ? error.code : 'server_unavailable'
  }
}

const numberValue = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const secondsMap = (value: unknown): CommercialQuota['estimatedSecondsByMode'] => {
  const map = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return { listen: numberValue(map.listen), consecutive: numberValue(map.consecutive), simul: numberValue(map.simul) }
}
const warningLevel = (value: unknown): CommercialQuota['warnLevel'] =>
  value === 90 || value === 20 || value === 10 || value === 5 ? value : null
