import type { CommercialRelayUiEvent } from '../../editionBridge'
import { relayStopReason } from '@shared/billing/tokenBilling'
import type { TokenPurchaseIntent } from './tokenIntentStore'
import { randomUUID } from 'node:crypto'
import { parseBillingBalance, parseBillingCatalog } from '@shared/billing/tokenBilling'
import type { BillingSource, TokenBillingResult, TokenBillingSnapshot } from '@shared/billing/tokenBilling'
import { stripeBillingUrl } from './tokenConfig'

export interface BillingRequest { body?: { sku: string } | Record<string, never>; key?: string }
const DELAYS = [2000, 4000, 8000, 16000, 30000, 60000, 60000] as const
const failure = (error: unknown): { ok: false; code: string } => ({ ok: false,
  code: error instanceof BillingRequestError ? error.code : 'server_unavailable' })
export class BillingRequestError extends Error { constructor(readonly code: string) { super(code) } }

/** Single main-process owner. Balance is a cache, never permission to dispatch a provider. */
export class TokenBilling {
  source: BillingSource = 'monthly'
  private relayStop: TokenBillingSnapshot['relayStop']
  private runway: TokenBillingSnapshot['runway']
  private balance: TokenBillingSnapshot['balance'] = null
  private checkoutState: TokenBillingSnapshot['checkout'] = 'idle'
  private error: string | null = null
  private intent: { sku: string; key: string; url?: string } | null = null
  private checkoutFlight: Promise<TokenBillingResult> | null = null
  private refreshFlight: Promise<TokenBillingResult> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private deadline = 0
  private remaining = 0
  private generation = 0
  constructor(private readonly deps: {
    request(path: string, request?: BillingRequest): Promise<unknown>
    open(url: string): Promise<void>
    enabled(): boolean
    readIntent?(): TokenPurchaseIntent | null
    writeIntent?(intent: TokenPurchaseIntent | null): void
    onChange?(snapshot: TokenBillingSnapshot): void
  }) {}
  snapshot(): TokenBillingSnapshot { return { ...(this.relayStop ? { relayStop: this.relayStop } : {}),
    ...(this.runway ? { runway: this.runway } : {}), balance: this.balance, source: this.source,
    watching: this.deadline > Date.now() && this.remaining > 0, checkout: this.checkoutState, error: this.error, ...(this.intent ? { pendingSku: this.intent.sku } : {}) } }
  onRelayUiEvent(event: CommercialRelayUiEvent): void {
    if (event.type === 'quota_exhausted') {
      const reason = relayStopReason(event.reason)
      if (!reason) return
      this.relayStop = { reason, source: event.billingSource === 'prepaid' ? 'prepaid' : 'monthly' }
    } else if (event.type === 'runway_snapshot' && event.runway?.billingProfile === 'dedicated_input_audio_v1') {
      this.runway = event.runway
      this.relayStop = undefined
    } else if (event.type === 'runway_unavailable') {
      this.runway = undefined
    } else return
    this.publish()
  }
  private publish(): void { this.deps.onChange?.(this.snapshot()) }
  async catalog() {
    if (!this.deps.enabled()) return failure(null)
    try {
      const catalog = parseBillingCatalog(await this.deps.request('/v1/catalog'))
      if (!catalog) throw new Error('invalid_catalog')
      return { ok: true as const, value: catalog }
    } catch (e) { return failure(e) }
  }
  restorePendingIntent(): void {
    if (!this.deps.enabled() || this.intent) return
    try {
      const intent = this.deps.readIntent?.()
      if (intent) { this.intent = intent; this.checkoutState = 'unknown'; this.startWatching(); this.publish() }
    } catch { this.error = 'server_unavailable'; this.publish() }
  }
  refresh(): Promise<TokenBillingResult> {
    if (this.refreshFlight) return this.refreshFlight
    if (!this.deps.enabled()) return Promise.resolve(failure(null))
    const generation = this.generation
    const operation = (async (): Promise<TokenBillingResult> => {
      try {
        const balance = parseBillingBalance(await this.deps.request('/v1/balance'))
        if (generation !== this.generation) return { ok: false, code: 'stale_token' }
        if (!balance) throw new Error('invalid_balance')
        this.balance = balance; this.error = null
        return { ok: true, value: undefined }
      } catch (e) {
        if (generation === this.generation) this.error = failure(e).code
        return failure(e)
      } finally { if (generation === this.generation) this.publish() }
    })()
    this.refreshFlight = operation
    void operation.finally(() => { if (this.refreshFlight === operation) this.refreshFlight = null })
    return operation
  }
  checkout(sku: unknown): Promise<TokenBillingResult> {
    if (!this.deps.enabled()) return Promise.resolve(failure(null))
    if (typeof sku !== 'string' || !sku || sku.length > 128) return Promise.resolve({ ok: false, code: 'bad_request' })
    // An unresolved intent cannot be silently replaced by a different purchase.
    if (this.intent && this.intent.sku !== sku) return Promise.resolve({ ok: false, code: 'checkout_pending' })
    if (this.checkoutFlight) return this.checkoutFlight
    try {
      this.intent ??= this.deps.readIntent?.() ?? { sku, key: randomUUID() }
      if (this.intent.sku !== sku) return Promise.resolve({ ok: false, code: 'checkout_pending' })
      this.deps.writeIntent?.({ sku: this.intent.sku, key: this.intent.key })
    } catch { return Promise.resolve(failure(null)) }
    const intent = this.intent, generation = this.generation
    // A lost response can still have created a Checkout. Observe balance without creating another intent.
    this.startWatching()
    this.checkoutState = 'opening'; this.publish()
    const operation = (async (): Promise<TokenBillingResult> => {
      try {
        if (!intent.url) {
          const result = await this.deps.request('/v1/checkout', { body: { sku }, key: intent.key }) as { id?: unknown; url?: unknown }
          const url = stripeBillingUrl(result?.url, 'checkout')
          if (typeof result?.id !== 'string' || !result.id || !url) throw new Error('invalid_checkout')
          intent.url = url
        }
        if (generation !== this.generation || !this.deps.enabled()) return { ok: false, code: 'stale_token' }
        await this.deps.open(intent.url)
        if (generation !== this.generation) return { ok: false, code: 'stale_token' }
        this.checkoutState = 'open'; this.error = null
        this.startWatching()
        return { ok: true, value: undefined }
      } catch (e) {
        if (generation === this.generation) {
          this.error = failure(e).code
          this.checkoutState = ['subscription_already_exists', 'subscription_checkout_pending', 'checkout_expired', 'unknown_product', 'bad_request'].includes(this.error) ? 'idle' : 'unknown'
          if (this.checkoutState === 'idle') {
            try { this.deps.writeIntent?.(null); this.intent = null }
            catch { this.checkoutState = 'unknown' }
          }
        }
        return failure(e)
      } finally { if (generation === this.generation) this.publish() }
    })()
    this.checkoutFlight = operation
    void operation.finally(() => { if (this.checkoutFlight === operation) this.checkoutFlight = null })
    return operation
  }
  /** A new intent is explicit; response-loss retries use checkout(), never this method. */
  newPurchase(): TokenBillingResult {
    if (!this.deps.enabled()) return failure(null)
    if (this.checkoutFlight || this.checkoutState === 'unknown') return { ok: false, code: 'checkout_pending' }
    try { this.deps.writeIntent?.(null) } catch { return failure(null) }
    this.intent = null; this.checkoutState = 'idle'; this.publish()
    return { ok: true, value: undefined }
  }
  async portal(): Promise<TokenBillingResult> {
    if (!this.deps.enabled()) return failure(null)
    const generation = this.generation
    try {
      const result = await this.deps.request('/v1/portal', { body: {} }) as { url?: unknown }
      const url = stripeBillingUrl(result?.url, 'portal')
      if (!url) throw new Error('invalid_portal')
      if (generation !== this.generation || !this.deps.enabled()) return { ok: false, code: 'stale_token' }
      await this.deps.open(url)
      if (generation !== this.generation || !this.deps.enabled()) return { ok: false, code: 'stale_token' }
      this.startWatching()
      this.publish()
      return { ok: true, value: undefined }
    } catch (e) { return failure(e) }
  }
  async selectSource(value: unknown): Promise<TokenBillingResult> {
    if (!this.deps.enabled()) return failure(null)
    if (value !== 'monthly' && value !== 'prepaid') return { ok: false, code: 'bad_request' }
    if (value === 'prepaid' && (!this.balance || this.balance.prepaid.available_micro <= 0)) return { ok: false, code: 'insufficient_balance' }
    this.source = value; this.publish()
    return { ok: true, value: undefined }
  }
  private startWatching(): void {
    if (this.deadline > Date.now()) return
    this.deadline = Date.now() + 240000; this.remaining = DELAYS.length + 1
    this.schedule(0)
  }
  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.poll() }, delay)
    this.timer.unref?.()
  }
  private async poll(): Promise<void> {
    if (this.remaining <= 0 || Date.now() >= this.deadline) { this.remaining = 0; this.publish(); return }
    const generation = this.generation
    this.remaining--
    await this.refresh()
    if (generation !== this.generation) return
    if (this.remaining > 0 && Date.now() < this.deadline) this.schedule(DELAYS[DELAYS.length - this.remaining] ?? 60000)
    else { this.remaining = 0; this.publish() }
  }
  observeReturn(): void {
    // Focus spends the SAME finite budget; it never renews the deadline.
    if (this.remaining > 0 && Date.now() < this.deadline && !this.refreshFlight) this.schedule(0)
  }
  dispose(): void {
    this.relayStop = undefined; this.runway = undefined
    this.generation++; if (this.timer) clearTimeout(this.timer)
    this.timer = null; this.remaining = 0; this.deadline = 0; this.balance = null
    this.source = 'monthly'; this.intent = null; this.checkoutState = 'idle'; this.error = null
    this.refreshFlight = null; this.checkoutFlight = null; this.publish()
  }
}
