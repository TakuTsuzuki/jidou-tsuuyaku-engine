import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { openExternalUrl } from '../externalOpen'
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'
import {
  COMMERCIAL_AUTH_PROVIDER,
  COMMERCIAL_AUTH_SCHEME,
  commercialCallbackUrl,
  commercialRuntimeConfig,
  type CommercialRuntimeConfig
} from './config'
import type {
  CommercialAuthState,
  CommercialAdmissionReceipt,
  CommercialAccountDeleteCancellation,
  CommercialAccountDeleteReceipt,
  CommercialAccountExportReceipt,
  CommercialCreditExpiryFact,
  CommercialCatalogProduct,
  CommercialConsentRequirement,
  CommercialErrorCode,
  CommercialProfile,
  CommercialQuota,
  CommercialResult,
  CommercialSupportTicket,
  CommercialSupportTicketStatus
} from './types'
import {
  PurchaseHttpError
} from './billing/purchaseCoordinator'
import { PurchaseDeviceSecretStore } from './billing/deviceSecretStore'
import { COMMERCIAL_LAUNCH_MODES, hasExactCommercialLaunchModes } from '@shared/commercialLaunchProfile'
import {
  CommercialCredentialHydrator,
  type CommercialCredentialReader,
  type CommercialStoredTokens
} from './credentialHydration'
import { commercialCredentialReader } from './credentialReader'
import { parseFeatureEntitlements } from '@shared/billing/flexiblePricing'
import {
  LLM_USAGE_SCOPE,
  LLM_USAGE_TOKEN_PATH,
  llmUsageTokenFresh,
  parseLlmUsageToken,
  type LlmUsageToken
} from './llmUsageToken'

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

type StoredTokens = CommercialStoredTokens

class TokenStore {
  private readonly path = join(app.getPath('userData'), 'commercial-auth.bin')
  private readonly signedOutPath = join(app.getPath('userData'), 'commercial-auth-signed-out.json')
  private readonly hydrator: CommercialCredentialHydrator

  constructor(reader: CommercialCredentialReader, onAccepted: (tokens: StoredTokens) => void) {
    this.hydrator = new CommercialCredentialHydrator(reader, onAccepted)
  }

  read(): StoredTokens | null {
    return this.hydrator.snapshot().tokens
  }

  status(): ReturnType<CommercialCredentialHydrator['snapshot']>['credentialStatus'] {
    return this.hydrator.snapshot().credentialStatus
  }

  hydrate(timeoutMs: number): Promise<ReturnType<CommercialCredentialHydrator['snapshot']>> {
    return this.hydrator.hydrate(timeoutMs)
  }

  write(tokens: StoredTokens): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(this.path, safeStorage.encryptString(JSON.stringify(tokens)), { mode: 0o600 })
      this.hydrator.install(tokens)
      return true
    } catch {
      return false
    }
  }

  writeFresh(tokens: StoredTokens): boolean {
    if (!this.write(tokens)) return false
    try { unlinkSync(this.signedOutPath) } catch { /* first login */ }
    this.fsyncParent()
    return true
  }

  private fsyncParent(): void {
    let directory: number | null = null
    try { directory = openSync(dirname(this.signedOutPath), 'r'); fsyncSync(directory) } finally {
      if (directory !== null) closeSync(directory)
    }
  }

  sealSignedOut(): boolean {
    const temporary = `${this.signedOutPath}.tmp`
    let fd: number | null = null
    try {
      mkdirSync(dirname(this.signedOutPath), { recursive: true })
      fd = openSync(temporary, 'w', 0o600)
      writeSync(fd, JSON.stringify({ schemaVersion: 1, signedOutAt: new Date().toISOString() }))
      fsyncSync(fd)
      closeSync(fd)
      fd = null
      renameSync(temporary, this.signedOutPath)
      this.fsyncParent()
      return true
    } catch {
      if (fd !== null) { try { closeSync(fd) } catch { /* best effort */ } }
      try { unlinkSync(temporary) } catch { /* no temporary */ }
      return false
    }
  }

  clear(): void {
    this.hydrator.clear()
    try {
      unlinkSync(this.path)
    } catch {
      // A missing token file is already logged out.
    }
  }
}

export type LlmUsageAcquireResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly code: CommercialErrorCode }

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
    'supplier_paused',
    'consent_required',
    'not_entitled',
    'frozen',
    'stale_token',
    'server_unavailable',
    'bad_request',
    'rate_limited',
    'not_found',
    'forbidden',
    'catalog_changed',
    'admission_token_invalid',
    'admission_campaign_inactive',
    'admission_capacity_reached'
  ])
  return typeof value === 'string' && known.has(value as CommercialErrorCode)
    ? (value as CommercialErrorCode)
    : 'server_unavailable'
}

export class CommercialController {
  private readonly tokens: TokenStore
  private readonly purchaseDeviceSecret = new PurchaseDeviceSecretStore(
    join(app.getPath('userData'), 'commercial-purchase-device-secret.bin'),
    safeStorage
  )
  private attempt: (PkceAttempt & { generation: number }) | null = null
  private loginInFlight: Promise<CommercialResult> | null = null
  private authGeneration = 0
  private admissionSealed = false
  private readonly activeRequests = new Set<AbortController>()
  private profile: CommercialProfile | null = null
  /** S67-3: platform usage token for `/llm/v1/*`, bound to the authority generation that issued it. */
  private llmUsage: { readonly token: LlmUsageToken; readonly generation: number } | null = null
  private readonly supportStatusTokens = new Map<string, string>()
  private readonly appBootMeasurementId = randomUUID()
  private readonly appBootOccurredAt = new Date().toISOString()
  private appBootMeasurementRecorded = false
  private authorityLostHandler: (
    reason: 'api_stale_token' | 'relay_refresh_failed',
    generation: number
  ) => Promise<void> = async () => undefined
  /**
   * 01 §5: 同一購入試行の再送は同じIdempotency-Keyで既存purchase_intentの
   * checkout_urlを再現させる(応答喪失でpurchase行・Checkoutを増やさない)。
   * 成功したときだけ破棄し、失敗・応答喪失の再試行では再利用する。
   */
  private readonly credentialTimeoutMs: number

  constructor(options: {
    credentialReader?: CommercialCredentialReader
    credentialTimeoutMs?: number
  } = {}) {
    this.credentialTimeoutMs = options.credentialTimeoutMs ?? 5_000
    this.tokens = new TokenStore(options.credentialReader ?? commercialCredentialReader, () => undefined)
  }

  hydrateCredential(): Promise<ReturnType<CommercialCredentialHydrator['snapshot']>> {
    return this.tokens.hydrate(this.credentialTimeoutMs)
  }

  install(): void {
    app.setAsDefaultProtocolClient(COMMERCIAL_AUTH_SCHEME)
  }

  authState(): CommercialAuthState {
    const credentials = this.tokens.read()
    const credentialStatus = this.tokens.status()
    return {
      // Sealing means "effects are revoked", not "cleanup is complete". Keep
      // the account signed in until the tombstone clears the credential.
      signedIn: credentials !== null,
      profile: this.profile,
      credentialStatus,
      accountLifecycle: this.admissionSealed && credentials !== null
        ? 'revoking'
        : credentials !== null
          ? 'active'
          : credentialStatus === 'loading'
            ? 'loading'
            : 'signed_out'
    }
  }

  setAuthorityLostHandler(handler: typeof this.authorityLostHandler): void {
    this.authorityLostHandler = handler
  }

  authorityGeneration(): number {
    return this.authGeneration
  }

  hasStoredAuthority(): boolean {
    return this.tokens.read() !== null
  }

  private async reportAuthorityLost(
    reason: 'api_stale_token' | 'relay_refresh_failed',
    generation: number
  ): Promise<void> {
    // A response from an old auth epoch must never revoke a newer login.
    if (generation !== this.authGeneration || this.admissionSealed || !this.tokens.read()) return
    await this.authorityLostHandler(reason, generation)
  }

  /** Stop/logout seals all new HTTP, refresh, deep-link and purchase admission before drain begins. */
  sealAdmission(): void {
    if (this.admissionSealed) return
    this.admissionSealed = true
    this.authGeneration++
    this.attempt = null
    for (const request of this.activeRequests) request.abort()
  }

  /** Called only after the durable signed-out tombstone has been committed. */
  releaseAdmissionAfterLogout(): void {
    this.admissionSealed = false
  }

  isAdmissionSealed(): boolean {
    return this.admissionSealed
  }

  /** T99: relayのHTTP/WS Upgrade専用。tokenはmain内だけを通りrenderer DTOへ出ない。 */
  async relayAccessToken(forceRefresh = false): Promise<string | null> {
    if (this.admissionSealed) return null
    const config = commercialRuntimeConfig()
    const tokens = this.tokens.read()
    if (!config || !tokens) return null
    if (!forceRefresh) return tokens.access_token
    const generation = this.authGeneration
    if (!(await this.refreshTokens(config, tokens))) {
      await this.reportAuthorityLost('relay_refresh_failed', generation)
      return null
    }
    return this.tokens.read()?.access_token ?? null
  }

  /** Cleanup-only authority retained while new admission is sealed. */
  relayCleanupAccessToken(): string | null {
    return this.tokens.read()?.access_token ?? null
  }

  /**
   * S67-3: obtain the platform usage token that authorizes `/llm/v1/*`. The user JWT only
   * authenticates the issuance call (`/api/*` surface, same authority-loss lifecycle as `/api/me`);
   * the LLM entry itself never sees it. Cached per authority generation until shortly before expiry.
   */
  async acquireLlmUsageToken(force = false): Promise<LlmUsageAcquireResult> {
    const generation = this.authGeneration
    const cached = this.llmUsage
    if (!force && cached && cached.generation === generation && llmUsageTokenFresh(cached.token, Date.now())) {
      return { ok: true, token: cached.token.token }
    }
    this.llmUsage = null
    try {
      const response = await this.apiResponse(LLM_USAGE_TOKEN_PATH, {
        method: 'POST',
        headers: { 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ usage_scope: LLM_USAGE_SCOPE })
      })
      const parsed = parseLlmUsageToken(await response.json().catch(() => null), Date.now())
      if (!parsed) return { ok: false, code: 'server_unavailable' }
      if (this.authGeneration !== generation) return { ok: false, code: 'stale_token' }
      this.llmUsage = { token: parsed, generation }
      return { ok: true, token: parsed.token }
    } catch (error) {
      return { ok: false, code: error instanceof CommercialApiError ? error.code : 'server_unavailable' }
    }
  }

  /**
   * Commercial metered-LLM transport (S67-3). Bearer = platform usage token. A 401 from the LLM
   * entry means that token expired or was revoked: re-issue once and resend with the same
   * Idempotency-Key. Account authority is judged by the issuance call, never by the LLM proxy,
   * so an LLM 401 can not cascade into `api_stale_token`.
   */
  async meteredLlmFetch(
    input: RequestInfo | URL,
    init: RequestInit = {},
    retried = false
  ): Promise<Response> {
    if (this.admissionSealed) throw new CommercialApiError('stale_token')
    const runtime = commercialRuntimeConfig()
    if (!runtime || !this.tokens.read()) throw new CommercialApiError('stale_token')
    const target = new URL(
      typeof input === 'string' || input instanceof URL ? input.toString() : input.url
    )
    const api = new URL(runtime.apiUrl)
    if (target.origin !== api.origin || !target.pathname.startsWith('/llm/v1/')) {
      throw new CommercialApiError('bad_request', 400)
    }
    const usage = await this.acquireLlmUsageToken(retried)
    if (!usage.ok) throw new CommercialApiError(usage.code)
    const sourceHeaders = input instanceof Request ? input.headers : undefined
    const headers = new Headers(sourceHeaders)
    new Headers(init.headers).forEach((value, key) => headers.set(key, value))
    headers.set('Authorization', `Bearer ${usage.token}`)
    const response = await this.boundFetch(target.toString(), { ...init, headers })
    if (response.status !== 401 || retried) return response
    return this.meteredLlmFetch(input, init, true)
  }

  /** Account raw identifiers never leave main or enter the purchase store key. */
  purchaseAccountBinding(): string | null {
    if (this.admissionSealed) return null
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

  beginLogin(): Promise<CommercialResult> {
    if (this.admissionSealed) return Promise.resolve({ ok: false, code: 'stale_token' })
    if (this.loginInFlight) return this.loginInFlight
    const operation = this.openLoginOnce()
    this.loginInFlight = operation
    void operation.finally(() => {
      if (this.loginInFlight === operation) this.loginInFlight = null
    })
    return operation
  }

  private async openLoginOnce(): Promise<CommercialResult> {
    const config = commercialRuntimeConfig()
    if (!config) return { ok: false, code: 'server_unavailable' }
    this.attempt = { ...createPkceAttempt(), generation: ++this.authGeneration }
    const attempt = this.attempt
    const url = new URL(`${config.supabaseUrl}/auth/v1/authorize`)
    url.searchParams.set('provider', COMMERCIAL_AUTH_PROVIDER) // Supabase /authorize は provider 必須
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_to', commercialCallbackUrl())
    url.searchParams.set('code_challenge', challengeFor(attempt.verifier))
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('state', attempt.state)
    try {
      await openExternalUrl(url.toString())
      return { ok: true, value: undefined }
    } catch {
      if (this.attempt === attempt) this.attempt = null
      return { ok: false, code: 'server_unavailable' }
    }
  }

  async handleDeepLink(rawUrl: string): Promise<CommercialResult> {
    if (this.admissionSealed) return { ok: false, code: 'stale_token' }
    const attempt = this.attempt
    if (!attempt) return { ok: false, code: 'stale_token' }
    const callback = validatePkceCallback(rawUrl, attempt)
    this.attempt = null // callbacks are one-time even when validation fails
    if (!callback.ok) return { ok: false, code: 'stale_token' }
    const config = commercialRuntimeConfig()
    if (!config) return { ok: false, code: 'server_unavailable' }
    try {
      const response = await this.boundFetch(`${config.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
        method: 'POST',
        headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_code: callback.code, code_verifier: attempt.verifier })
      })
      const body = (await response.json().catch(() => ({}))) as Partial<StoredTokens> & { code?: unknown }
      if (!response.ok || !body.access_token || !body.refresh_token) throw new CommercialApiError(errorCode(body.code))
      if (attempt.generation !== this.authGeneration) throw new CommercialApiError('stale_token')
      if (!this.tokens.writeFresh({ access_token: body.access_token, refresh_token: body.refresh_token })) {
        throw new CommercialApiError('server_unavailable')
      }
      const refreshed = await this.refreshAccount()
      return refreshed.ok ? { ok: true, value: undefined } : refreshed
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async refreshAccount(): Promise<CommercialResult<CommercialAuthState>> {
    const generation = this.authGeneration
    try {
      const me = await this.apiJson<Record<string, unknown>>('/api/me')
      if (generation !== this.authGeneration) return { ok: false, code: 'stale_token' }
      this.profile = {
        accountState: me.account_state === 'closing' || me.account_state === 'closed' ? me.account_state : 'active',
        plan: typeof me.plan === 'string' ? me.plan : null,
        subscriptionStatus: typeof me.subscription_status === 'string' ? me.subscription_status : null,
        nextBillingAt: typeof me.next_billing_at === 'string' ? me.next_billing_at : null,
        featureEntitlements: parseFeatureEntitlements(me.feature_entitlements)
      }
      return { ok: true, value: this.authState() }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  /** Best-effort experiment funnel marker. The fixed body cannot carry meeting content or secrets. */
  async recordAppBootMeasurement(): Promise<boolean> {
    if (this.appBootMeasurementRecorded) return true
    try {
      const body = await this.apiJson<Record<string, unknown>>('/api/initial-market/measurements', {
        method: 'POST',
        body: JSON.stringify({
          event_id: this.appBootMeasurementId,
          milestone: 'app_boot',
          occurred_at: this.appBootOccurredAt
        })
      })
      if (body.accepted !== true || typeof body.idempotent !== 'boolean' || !uuidValue(body.event_id)) {
        return false
      }
      this.appBootMeasurementRecorded = true
      return true
    } catch {
      return false
    }
  }

  async quota(): Promise<CommercialResult<CommercialQuota>> {
    try {
      const quota = await this.apiJson<Record<string, unknown>>('/api/quota')
      const estimatedSecondsByMode = secondsMap(quota.estimated_seconds_by_mode)
      const warnLevelByMode = warningMap(quota.warn_level_by_mode)
      const expiryFacts = parseCreditExpiryFacts(quota.expiry_facts)
      const balanceJpy = nonnegativeSafeInteger(quota.balance_jpy)
      const remainingSen = nonnegativeSafeInteger(quota.remaining_sen)
      // S38-10: additive field; an older server omits it (=0). A present but invalid value is
      // the same money-field class as S38-7 and rejects the whole response.
      const heldSen = quota.held_sen === undefined ? 0 : nonnegativeSafeInteger(quota.held_sen)
      if (!estimatedSecondsByMode || !warnLevelByMode || !expiryFacts || balanceJpy === null ||
        remainingSen === null || heldSen === null) {
        throw new CommercialApiError('server_unavailable')
      }
      return {
        ok: true,
        value: {
          entitledNow: quota.entitled_now === true,
          blocked: quota.blocked === true,
          balanceJpy,
          remainingSen,
          heldSen,
          estimatedSecondsByMode,
          warnLevelByMode,
          warnLevel: warningLevel(quota.warn_level),
          computedAt: typeof quota.computed_at === 'string' ? quota.computed_at : '',
          expiryFacts
        }
      }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async catalog(): Promise<CommercialResult<CommercialCatalogProduct[]>> {
    try {
      const body = await this.apiJson<{ products?: unknown }>('/api/catalog')
      if (!Array.isArray(body.products)) throw new CommercialApiError('server_unavailable')
      const products: CommercialCatalogProduct[] = []
      for (const value of body.products) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          throw new CommercialApiError('server_unavailable')
        }
        const product = value as Record<string, unknown>
        if (product.kind !== 'pack') continue
        const amountJpy = nonnegativeSafeInteger(product.amount_jpy)
        const sen = nonnegativeSafeInteger(product.sen)
        if (typeof product.price_version !== 'string' || product.price_version.length === 0 ||
          amountJpy === null || sen === null) throw new CommercialApiError('server_unavailable')
        products.push({ kind: 'pack', priceVersion: product.price_version, amountJpy, sen, currency: 'jpy' })
      }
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
                requirement.kind === 'terms'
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
    if (requirements.length !== 1 || requirements[0].kind !== 'terms' ||
      requirements[0].docVersion.length === 0 || requirements[0].docHash.length === 0) {
      return { ok: false, code: 'bad_request' }
    }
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

  /**
   * Q22: campaign tokens are single-use request material. They are never normalized,
   * persisted, logged, or projected back to renderer DTOs.
   */
  async redeemAdmission(campaignToken: string): Promise<CommercialResult<CommercialAdmissionReceipt>> {
    const codePointLength = Array.from(campaignToken).length
    if (codePointLength < 43 || codePointLength > 512) {
      return { ok: false, code: 'admission_token_invalid' }
    }
    try {
      const body = await this.apiJson<Record<string, unknown>>('/api/admission/redeem', {
        method: 'POST',
        body: JSON.stringify({ campaign_token: campaignToken })
      })
      if (body.admitted !== true || typeof body.idempotent !== 'boolean') {
        throw new CommercialApiError('server_unavailable')
      }
      return { ok: true, value: { admitted: true, idempotent: body.idempotent } }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async createSupportTicket(input: {
    contact: string
    severity: 'normal' | 'critical'
    summary: string
  }): Promise<CommercialResult<CommercialSupportTicket>> {
    if (input.contact.length < 3 || input.contact.length > 320 ||
      !['normal', 'critical'].includes(input.severity) ||
      input.summary.length < 1 || input.summary.length > 2_000) {
      return { ok: false, code: 'bad_request' }
    }
    try {
      const body = await this.apiJson<Record<string, unknown>>('/api/support/tickets', {
        method: 'POST', body: JSON.stringify(input)
      })
      const ticketId = uuidValue(body.ticket_id)
      const statusToken = uuidValue(body.status_token)
      if (!ticketId || !statusToken || typeof body.state !== 'string' || body.state.length === 0 ||
        body.intake !== '24x7-bot' || body.human_hours !== 'Japan business weekdays 10:00-18:00 JST' ||
        body.critical_initial_response_objective !== 'PT24H' ||
        !Array.isArray(body.bot_authority) || body.bot_authority.length !== 0) {
        throw new CommercialApiError('server_unavailable')
      }
      this.supportStatusTokens.set(ticketId, statusToken)
      return { ok: true, value: {
        ticketId, state: body.state, intake: body.intake, humanHours: body.human_hours,
        criticalInitialResponseObjective: body.critical_initial_response_objective, botAuthority: []
      } }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async supportTicketStatus(ticketId: string): Promise<CommercialResult<CommercialSupportTicketStatus>> {
    const statusToken = this.supportStatusTokens.get(ticketId)
    if (!uuidValue(ticketId) || !statusToken) return { ok: false, code: 'not_found' }
    try {
      const body = await this.apiJson<Record<string, unknown>>(
        `/api/support/tickets/${encodeURIComponent(ticketId)}?token=${encodeURIComponent(statusToken)}`
      )
      const dueAt = body.human_initial_response_due_at === null
        ? null
        : isoDateValue(body.human_initial_response_due_at)
      const createdAt = isoDateValue(body.created_at)
      if (uuidValue(body.ticket_id) !== ticketId || typeof body.state !== 'string' ||
        (body.severity !== 'normal' && body.severity !== 'critical') || !createdAt ||
        (body.human_initial_response_due_at !== null && !dueAt) ||
        body.human_hours !== 'Japan business weekdays 10:00-18:00 JST') {
        throw new CommercialApiError('server_unavailable')
      }
      return { ok: true, value: {
        ticketId, state: body.state, severity: body.severity, createdAt,
        humanInitialResponseDueAt: dueAt, humanHours: body.human_hours
      } }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async requestAccountExport(): Promise<CommercialResult<CommercialAccountExportReceipt>> {
    try {
      const body = await this.apiJson<Record<string, unknown>>('/api/me/export')
      if (typeof body.state !== 'string' || !SHA256.test(String(body.inventory_sha256 ?? ''))) {
        throw new CommercialApiError('server_unavailable')
      }
      return { ok: true, value: { state: body.state, inventorySha256: String(body.inventory_sha256) } }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async requestAccountDelete(confirmation: unknown): Promise<CommercialResult<CommercialAccountDeleteReceipt>> {
    if (confirmation !== 'delete-account') return { ok: false, code: 'bad_request' }
    try {
      const stepUpReceipt = await this.lifecycleAuthority('delete', 'delete-account')
      const body = await this.apiJson<Record<string, unknown>>('/api/me', {
        method: 'DELETE', body: JSON.stringify({ confirmation, step_up_receipt: stepUpReceipt })
      })
      const requestId = uuidValue(body.request_id)
      const cancelUntil = isoDateValue(body.cancel_until)
      const purgeDueAt = isoDateValue(body.purge_due_at)
      if (!requestId || body.state !== 'pending' || !cancelUntil || !purgeDueAt ||
        typeof body.external_blocker !== 'string' || body.external_blocker.length === 0) {
        throw new CommercialApiError('server_unavailable')
      }
      return { ok: true, value: {
        requestId, state: 'pending', cancelUntil, purgeDueAt, externalBlocker: body.external_blocker
      } }
    } catch (error) {
      return { ok: false, code: this.toErrorCode(error) }
    }
  }

  async cancelAccountDelete(confirmation: unknown): Promise<CommercialResult<CommercialAccountDeleteCancellation>> {
    if (confirmation !== 'recover-account') return { ok: false, code: 'bad_request' }
    try {
      const stepUpReceipt = await this.lifecycleAuthority('cancel', 'recover-account')
      const body = await this.apiJson<Record<string, unknown>>('/api/me/delete-cancellation', {
        method: 'POST', body: JSON.stringify({ confirmation, step_up_receipt: stepUpReceipt })
      })
      const requestId = uuidValue(body.request_id)
      if (!requestId || body.state !== 'cancelled' || body.sessions_restored !== false) {
        throw new CommercialApiError('server_unavailable')
      }
      return { ok: true, value: { requestId, state: 'cancelled', sessionsRestored: false } }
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
    const ownsSeal = !this.admissionSealed
    if (ownsSeal) this.sealAdmission()
    const tombstoned = this.tokens.sealSignedOut()
    this.tokens.clear()
    this.profile = null
    this.llmUsage = null
    this.supportStatusTokens.clear()
    if (ownsSeal) this.releaseAdmissionAfterLogout()
    return tombstoned ? { ok: true, value: undefined } : { ok: false, code: 'server_unavailable' }
  }

  private async apiJson<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
    return await (await this.apiResponse(path, init, retried)).json() as T
  }

  private async lifecycleAuthority(
    action: 'delete' | 'cancel',
    confirmation: 'delete-account' | 'recover-account'
  ): Promise<{ snapshot: Record<string, unknown>; signature: string }> {
    const body = await this.apiJson<Record<string, unknown>>('/api/me/lifecycle-authority', {
      method: 'POST', body: JSON.stringify({ action, confirmation })
    })
    if (!body.snapshot || typeof body.snapshot !== 'object' || Array.isArray(body.snapshot) ||
      typeof body.signature !== 'string' || body.signature.length === 0) {
      throw new CommercialApiError('server_unavailable')
    }
    return { snapshot: body.snapshot as Record<string, unknown>, signature: body.signature }
  }

  private async apiResponse(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
    if (this.admissionSealed) throw new CommercialApiError('stale_token')
    const authorityGeneration = this.authGeneration
    const config = commercialRuntimeConfig()
    const tokens = this.tokens.read()
    if (!config || !tokens) throw new CommercialApiError('stale_token')
    const response = await this.boundFetch(`${config.apiUrl}${path}`, {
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
    if (code === 'stale_token') {
      await this.reportAuthorityLost('api_stale_token', authorityGeneration)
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
    if (this.admissionSealed) return false
    const generation = this.authGeneration
    try {
      const response = await this.boundFetch(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: config.supabaseAnonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh_token })
      })
      const body = (await response.json().catch(() => ({}))) as Partial<StoredTokens>
      return response.ok && !!body.access_token && !!body.refresh_token &&
        generation === this.authGeneration && this.tokens.write(body as StoredTokens)
    } catch {
      return false
    }
  }

  private toErrorCode(error: unknown): CommercialErrorCode {
    return error instanceof CommercialApiError ? error.code : 'server_unavailable'
  }

  private async boundFetch(input: string, init: RequestInit): Promise<Response> {
    if (this.admissionSealed) throw new CommercialApiError('stale_token')
    const generation = this.authGeneration
    const controller = new AbortController()
    const callerSignal = init.signal
    const abortFromCaller = (): void => controller.abort()
    if (callerSignal?.aborted) controller.abort()
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true })
    this.activeRequests.add(controller)
    try {
      const response = await fetch(input, { ...init, signal: controller.signal })
      if (this.admissionSealed || generation !== this.authGeneration) {
        throw new CommercialApiError('stale_token')
      }
      return response
    } catch (error) {
      if (this.admissionSealed || generation !== this.authGeneration) {
        throw new CommercialApiError('stale_token')
      }
      throw error
    } finally {
      this.activeRequests.delete(controller)
      callerSignal?.removeEventListener('abort', abortFromCaller)
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SHA256 = /^[a-f0-9]{64}$/u
const uuidValue = (value: unknown): string | null =>
  typeof value === 'string' && UUID.test(value) ? value : null
const isoDateValue = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

function parseCreditExpiryFacts(value: unknown): CommercialCreditExpiryFact[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const parsed: CommercialCreditExpiryFact[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const fact = item as Record<string, unknown>
    const grantId = typeof fact.grant_id === 'string'
      ? fact.grant_id
      : typeof fact.grant_id === 'number' && Number.isSafeInteger(fact.grant_id)
        ? String(fact.grant_id)
        : null
    const noticeWindow = fact.notice_window === 'P14D' || fact.notice_window === 'P3D'
      ? fact.notice_window
      : null
    if (!grantId || !/^[1-9]\d*$/u.test(grantId) || typeof fact.expires_at !== 'string' ||
      !Number.isFinite(Date.parse(fact.expires_at)) || !noticeWindow ||
      fact.delivery !== 'best-effort-in-app') return null
    const key = `${grantId}:${fact.expires_at}:${noticeWindow}`
    if (seen.has(key)) return null
    seen.add(key)
    parsed.push({
      grantId, expiresAt: fact.expires_at, noticeWindow,
      delivery: 'best-effort-in-app'
    })
  }
  return parsed
}

const nonnegativeSafeInteger = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
const secondsMap = (value: unknown): CommercialQuota['estimatedSecondsByMode'] | null => {
  if (!hasExactCommercialLaunchModes(value)) return null
  if (!COMMERCIAL_LAUNCH_MODES.every((mode) => typeof value[mode] === 'number' &&
    Number.isSafeInteger(value[mode]) && (value[mode] as number) >= 0)) return null
  return { listen: value.listen as number, consecutive: value.consecutive as number, simul: value.simul as number }
}
const warningLevel = (value: unknown): CommercialQuota['warnLevel'] =>
  value === 90 || value === 20 || value === 10 || value === 5 ? value : null
const warningMap = (value: unknown): CommercialQuota['warnLevelByMode'] | null => {
  if (!hasExactCommercialLaunchModes(value)) return null
  const valid = (candidate: unknown): candidate is 90 | 20 | 10 | 5 | null =>
    candidate === null || candidate === 90 || candidate === 20 || candidate === 10 || candidate === 5
  if (!COMMERCIAL_LAUNCH_MODES.every((mode) => valid(value[mode]))) return null
  return {
    listen: value.listen as CommercialQuota['warnLevel'],
    consecutive: value.consecutive as CommercialQuota['warnLevel'],
    simul: value.simul as CommercialQuota['warnLevel']
  }
}
