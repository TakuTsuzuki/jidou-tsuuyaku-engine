import { createHash } from 'node:crypto'
import {
  COMMERCIAL_LAUNCH_MODES,
  COMMERCIAL_PRIMARY_PACK,
  hasExactCommercialLaunchModes
} from '@shared/commercialLaunchProfile'

import type { BillingEditionResult, CatalogSnapshot } from '../../../renderer/src/billing/types'

export type PurchaseState =
  | 'checkout_ready'
  | 'payment_processing'
  | 'credited'
  | 'expired'
  | 'needs_review'

export interface PurchaseStatusWire {
  purchase_attempt_id: string
  state: PurchaseState
  checkout_url: string | null
  amount_jpy: number
  currency: 'jpy'
  credit_sen: number
  price_version: string
  checkout_expires_at: string
  paid_at: string | null
  credited_at: string | null
  updated_at: string
  support_reference: string | null
}

export interface PurchaseApiPort {
  getCatalog(signal: AbortSignal): Promise<{ etag: string; body: unknown }>
  createPackCheckout(
    request: { idempotencyKey: string; ifMatch: string },
    signal: AbortSignal
  ): Promise<unknown>
  getPurchaseStatus(purchaseAttemptId: string, signal: AbortSignal): Promise<unknown>
}

export class PurchaseHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfterSeconds?: number
  ) {
    super(code)
  }
}

function isCatalogChanged(error: unknown): error is PurchaseHttpError {
  return error instanceof PurchaseHttpError && error.status === 412 && error.code === 'catalog_changed'
}

function isTerminalPurchaseState(state: PurchaseState | null): state is 'credited' | 'expired' {
  return state === 'credited' || state === 'expired'
}

interface CatalogProduct {
  kind: 'pack'
  priceVersion: string
  amountJpy: number
  creditSen: number
  currency: 'jpy'
  creditExpiresInDays: 180
  recurring: false
  taxTreatment: 'tax_included' | 'tax_excluded' | 'tax_exempt'
  estimatedSecondsByMode: Record<'listen' | 'consecutive' | 'simul', number>
  estimateRateCardVersion: string
  estimateComputedAt: string
}

interface LegalDocument {
  kind: 'commercial_transactions' | 'terms' | 'privacy' | 'refund_policy'
  version: string
  sha256: string
  url: string
}

interface PrivateCatalogSnapshot {
  id: string
  etag: string
  hash: string
  product: CatalogProduct
  legalDocuments: readonly LegalDocument[]
}

export interface PurchaseCatalogPresentation extends CatalogSnapshot {
  product: CatalogProduct
  legalDocuments: ReadonlyArray<Omit<LegalDocument, 'url'>>
}

export interface PurchasePublicState {
  purchaseAttemptId: string | null
  state: PurchaseState | null
  watcher: 'idle' | 'active' | 'delayed' | 'monitoring_paused' | 'transport_error'
  amountJpy: number | null
  creditSen: number | null
  priceVersion: string | null
  checkoutExpiresAt: string | null
  paidAt: string | null
  creditedAt: string | null
  supportReference: string | null
  localSupportReference: string | null
}

export interface PersistedPurchaseAttempt {
  accountBinding: string
  purchaseAttemptId: string | null
  idempotencyKey: string
  catalogEtag: string
  catalogSnapshotHash: string
  createdAt: number
  checkoutExpiresAt: string | null
  state: PurchaseState | null
  watcher: PurchasePublicState['watcher']
  pollAttempt: number
  amountJpy: number | null
  creditSen: number | null
  priceVersion: string | null
  paidAt: string | null
  creditedAt: string | null
  supportReference: string | null
  localSupportReference: string | null
  creditedNotified: boolean
}

export interface PurchaseStore {
  read(accountBinding: string): PersistedPurchaseAttempt | null
  write(value: PersistedPurchaseAttempt): void
  clear(accountBinding: string): void
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export class MemoryPurchaseStore implements PurchaseStore {
  private readonly values = new Map<string, PersistedPurchaseAttempt>()

  read(accountBinding: string): PersistedPurchaseAttempt | null {
    const value = this.values.get(accountBinding)
    return value ? clone(value) : null
  }

  write(value: PersistedPurchaseAttempt): void {
    this.values.set(value.accountBinding, clone(value))
  }

  clear(accountBinding: string): void {
    this.values.delete(accountBinding)
  }
}

export interface CommercialPurchaseCoordinatorDependencies {
  api: PurchaseApiPort
  store: PurchaseStore
  accountBinding(): string | null
  apiOrigin: string
  checkoutHosts: readonly string[]
  openExternal(url: string): Promise<void>
  now(): number
  random(): number
  idempotencyKey(): string
  localSupportReference(): string
  onCredited(attemptId: string): void | Promise<void>
  onState?(state: PurchasePublicState): void
  /** Lowest-level authority for every catalog/checkout/status/shell effect. */
  saleAllowed(): boolean
  setTimer?(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>
  clearTimer?(timer: ReturnType<typeof setTimeout>): void
}

const STRONG_ETAG = /^"[^"\r\n]+"$/u
const SHA256 = /^[0-9a-f]{64}$/u
const ATTEMPT_ID = /^.{16,255}$/u
const SUPPORT_REFERENCE = /^.{8,128}$/u
const LEGAL_KINDS = new Set<LegalDocument['kind']>([
  'commercial_transactions', 'terms', 'privacy', 'refund_policy'
])
const POLL_DELAYS_MS = [2_000, 3_000, 5_000, 8_000, 13_000, 21_000, 30_000] as const
const GET_DEADLINE_MS = 10_000
const POST_DEADLINE_MS = 20_000
const SHELL_DEADLINE_MS = 10_000
const DELAYED_MS = 2 * 60_000
const PAUSED_MS = 15 * 60_000

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function instant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function validateCheckoutUrl(rawUrl: string, allowedHosts: readonly string[]): boolean {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.port === '' &&
      allowedHosts.includes(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function validateLegalDocument(value: unknown, apiOrigin: string): LegalDocument | null {
  if (!record(value) ||
    typeof value.kind !== 'string' ||
    !LEGAL_KINDS.has(value.kind as LegalDocument['kind']) ||
    !nonEmpty(value.version) ||
    typeof value.sha256 !== 'string' ||
    !SHA256.test(value.sha256) ||
    !nonEmpty(value.url)) return null
  try {
    const url = new URL(value.url)
    const api = new URL(apiOrigin)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.origin !== api.origin) {
      return null
    }
    return {
      kind: value.kind as LegalDocument['kind'],
      version: value.version,
      sha256: value.sha256,
      url: url.toString()
    }
  } catch {
    return null
  }
}

function parseCatalog(body: unknown, etag: string, apiOrigin: string): PrivateCatalogSnapshot {
  if (!STRONG_ETAG.test(etag) || !record(body) || !nonEmpty(body.price_version) ||
    !Array.isArray(body.products) || body.products.length !== 1 ||
    !Array.isArray(body.legal_documents) || body.legal_documents.length !== 4) {
    throw new Error('invalid_catalog')
  }
  const product = body.products[0]
  const estimates = record(product) && record(product.estimated_seconds_by_mode)
    ? product.estimated_seconds_by_mode
    : null
  if (!record(product) || product.kind !== 'pack' || product.plan_key !== null ||
    product.price_version !== body.price_version || product.amount_jpy !== COMMERCIAL_PRIMARY_PACK.amountJpy ||
    product.sen !== COMMERCIAL_PRIMARY_PACK.creditSen || product.currency !== 'jpy' || product.recurring !== false ||
    product.credit_expires_in_days !== COMMERCIAL_PRIMARY_PACK.creditExpiresInDays || product.recurring !== false ||
    product.transferable !== false || product.cash_redeemable !== false ||
    !['tax_included', 'tax_excluded', 'tax_exempt'].includes(String(product.tax_treatment)) ||
    !estimates || !hasExactCommercialLaunchModes(estimates) ||
    !COMMERCIAL_LAUNCH_MODES.every((mode) => nonNegativeInteger(estimates[mode])) ||
    !nonEmpty(product.estimate_rate_card_version) || !instant(product.estimate_computed_at)) {
    throw new Error('invalid_catalog')
  }
  const legalDocuments = body.legal_documents.map((value) => validateLegalDocument(value, apiOrigin))
  if (legalDocuments.some((value) => value === null)) throw new Error('invalid_catalog')
  const typedLegal = legalDocuments as LegalDocument[]
  if (new Set(typedLegal.map((document) => document.kind)).size !== LEGAL_KINDS.size) {
    throw new Error('invalid_catalog')
  }
  const hash = sha256(JSON.stringify({ etag, body }))
  return deepFreeze({
    id: `catalog_${hash}`,
    etag,
    hash,
    product: {
      kind: 'pack',
      priceVersion: product.price_version as string,
      amountJpy: product.amount_jpy as number,
      creditSen: product.sen as number,
      currency: 'jpy',
      creditExpiresInDays: 180,
      recurring: false,
      taxTreatment: product.tax_treatment as CatalogProduct['taxTreatment'],
      estimatedSecondsByMode: {
        listen: estimates.listen as number,
        consecutive: estimates.consecutive as number,
        simul: estimates.simul as number
      },
      estimateRateCardVersion: product.estimate_rate_card_version as string,
      estimateComputedAt: product.estimate_computed_at as string
    },
    legalDocuments: typedLegal
  })
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  return value
}

function parseCheckout(value: unknown): PurchaseStatusWire & { created_at: string } {
  if (!record(value) || value.state !== 'checkout_ready' ||
    !ATTEMPT_ID.test(String(value.purchase_attempt_id ?? '')) ||
    !nonEmpty(value.checkout_url) || !positiveInteger(value.amount_jpy) || value.currency !== 'jpy' ||
    !positiveInteger(value.credit_sen) || !nonEmpty(value.price_version) ||
    !instant(value.checkout_expires_at) || !instant(value.created_at)) {
    throw new Error('invalid_purchase_checkout')
  }
  return {
    purchase_attempt_id: value.purchase_attempt_id as string,
    state: 'checkout_ready',
    checkout_url: value.checkout_url,
    amount_jpy: value.amount_jpy,
    currency: 'jpy',
    credit_sen: value.credit_sen,
    price_version: value.price_version,
    checkout_expires_at: value.checkout_expires_at,
    paid_at: null,
    credited_at: null,
    updated_at: value.created_at,
    support_reference: null,
    created_at: value.created_at
  }
}

function parseStatus(value: unknown, expectedAttemptId: string): PurchaseStatusWire {
  if (!record(value) || value.purchase_attempt_id !== expectedAttemptId ||
    !['checkout_ready', 'payment_processing', 'credited', 'expired', 'needs_review'].includes(String(value.state)) ||
    !positiveInteger(value.amount_jpy) || value.currency !== 'jpy' || !positiveInteger(value.credit_sen) ||
    !nonEmpty(value.price_version) || !instant(value.checkout_expires_at) || !instant(value.updated_at)) {
    throw new Error('invalid_purchase_status')
  }
  const state = value.state as PurchaseState
  const checkoutUrl = typeof value.checkout_url === 'string' ? value.checkout_url : null
  const paidAt = typeof value.paid_at === 'string' && instant(value.paid_at) ? value.paid_at : null
  const creditedAt = typeof value.credited_at === 'string' && instant(value.credited_at) ? value.credited_at : null
  const supportReference = typeof value.support_reference === 'string' ? value.support_reference : null
  const validCrossFields =
    (state === 'checkout_ready' && checkoutUrl !== null && paidAt === null && creditedAt === null && supportReference === null) ||
    (state === 'payment_processing' && checkoutUrl === null && creditedAt === null && supportReference === null) ||
    (state === 'credited' && checkoutUrl === null && paidAt !== null && creditedAt !== null && supportReference === null) ||
    (state === 'expired' && checkoutUrl === null && paidAt === null && creditedAt === null && supportReference === null) ||
    (state === 'needs_review' && checkoutUrl === null && creditedAt === null && supportReference !== null && SUPPORT_REFERENCE.test(supportReference))
  if (!validCrossFields) throw new Error('invalid_purchase_status')
  return {
    purchase_attempt_id: expectedAttemptId,
    state,
    checkout_url: checkoutUrl,
    amount_jpy: value.amount_jpy,
    currency: 'jpy',
    credit_sen: value.credit_sen,
    price_version: value.price_version,
    checkout_expires_at: value.checkout_expires_at,
    paid_at: paidAt,
    credited_at: creditedAt,
    updated_at: value.updated_at,
    support_reference: supportReference
  }
}

async function deadline<T>(
  milliseconds: number,
  operation: (signal: AbortSignal) => Promise<T>,
  controller = new AbortController()
): Promise<T> {
  let rejectTimeout: (error: Error) => void = () => undefined
  const timeout = new Promise<never>((_resolve, reject) => { rejectTimeout = reject })
  const timer = setTimeout(() => {
    controller.abort()
    rejectTimeout(new Error('operation_deadline_exceeded'))
  }, milliseconds)
  timer.unref?.()
  try {
    // AbortSignal alone is advisory: Electron shell/openExternal and some provider
    // adapters do not consume it. Promise.race is the hard caller deadline. The
    // operation's late settlement has no continuation that can mutate coordinator state.
    return await Promise.race([operation(controller.signal), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export class CommercialPurchaseCoordinator {
  readonly dependencies: CommercialPurchaseCoordinatorDependencies
  private readonly snapshots = new Map<string, PrivateCatalogSnapshot>()
  private confirmation: Promise<BillingEditionResult> | null = null
  private resumeFlight: Promise<PurchasePublicState | null> | null = null
  private reopenFlight: Promise<BillingEditionResult> | null = null
  private ownedStatusFlight: { attemptId: string; promise: Promise<PurchaseStatusWire | null> } | null = null
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private retryAfterFloorMs = 0
  private admissionSealed = false
  private admissionGeneration = 0
  private readonly activeOperations = new Set<AbortController>()

  constructor(dependencies: CommercialPurchaseCoordinatorDependencies) {
    this.dependencies = dependencies
  }

  async loadCatalog(): Promise<PurchaseCatalogPresentation> {
    if (!this.saleAllowed()) throw new Error('commercial_live_sale_disabled')
    const result = await this.admittedDeadline(GET_DEADLINE_MS, (signal) => this.dependencies.api.getCatalog(signal))
    const snapshot = parseCatalog(result.body, result.etag, this.dependencies.apiOrigin)
    this.snapshots.set(snapshot.id, snapshot)
    return {
      catalogSnapshotId: snapshot.id,
      product: snapshot.product,
      legalDocuments: snapshot.legalDocuments.map(({ kind, version, sha256: hash }) => ({ kind, version, sha256: hash }))
    }
  }

  confirm(catalogSnapshotId: string): Promise<BillingEditionResult> {
    if (this.admissionSealed || !this.saleAllowed()) {
      return Promise.resolve({ kind: 'temporarily_unavailable', retryable: true })
    }
    if (this.confirmation) return this.confirmation
    this.confirmation = this.confirmOnce(catalogSnapshotId).finally(() => {
      this.confirmation = null
    })
    return this.confirmation
  }

  private async confirmOnce(catalogSnapshotId: string): Promise<BillingEditionResult> {
    const accountBinding = this.dependencies.accountBinding()
    const snapshot = this.snapshots.get(catalogSnapshotId)
    if (!accountBinding || !snapshot) return { kind: 'temporarily_unavailable', retryable: true }
    const existing = this.dependencies.store.read(accountBinding)
    if (existing) {
      await this.resume()
      const refreshed = this.dependencies.store.read(accountBinding)
      if (refreshed && !isTerminalPurchaseState(refreshed.state)) {
        return refreshed.purchaseAttemptId
          ? { kind: 'started', purchaseAttemptId: refreshed.purchaseAttemptId }
          : { kind: 'temporarily_unavailable', retryable: true }
      }
      if (refreshed) this.dependencies.store.clear(accountBinding)
    }
    const latestResult = await this.admittedDeadline(GET_DEADLINE_MS, (signal) =>
      this.dependencies.api.getCatalog(signal))
    const latest = parseCatalog(latestResult.body, latestResult.etag, this.dependencies.apiOrigin)
    this.snapshots.set(latest.id, latest)
    if (latest.etag !== snapshot.etag || latest.hash !== snapshot.hash) {
      return {
        kind: 'catalog_changed',
        snapshot: {
          catalogSnapshotId: latest.id
        }
      }
    }
    const attempt: PersistedPurchaseAttempt = {
      accountBinding,
      purchaseAttemptId: null,
      idempotencyKey: this.dependencies.idempotencyKey(),
      catalogEtag: snapshot.etag,
      catalogSnapshotHash: snapshot.hash,
      createdAt: this.dependencies.now(),
      checkoutExpiresAt: null,
      state: null,
      watcher: 'active',
      pollAttempt: 0,
      amountJpy: null,
      creditSen: null,
      priceVersion: null,
      paidAt: null,
      creditedAt: null,
      supportReference: null,
      localSupportReference: null,
      creditedNotified: false
    }
    this.persist(attempt)
    let checkout: ReturnType<typeof parseCheckout>
    try {
      checkout = parseCheckout(await this.admittedDeadline(POST_DEADLINE_MS, (signal) =>
        this.dependencies.api.createPackCheckout({
          idempotencyKey: attempt.idempotencyKey,
          ifMatch: snapshot.etag
        }, signal)))
    } catch (error) {
      if (this.admissionSealed || !this.saleAllowed()) {
        return { kind: 'temporarily_unavailable', retryable: true }
      }
      if (isCatalogChanged(error)) {
        this.dependencies.store.clear(accountBinding)
        const latest = await this.loadCatalog()
        return { kind: 'catalog_changed', snapshot: latest }
      }
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    if (checkout.amount_jpy !== snapshot.product.amountJpy ||
      checkout.credit_sen !== snapshot.product.creditSen ||
      checkout.price_version !== snapshot.product.priceVersion) {
      attempt.localSupportReference = this.dependencies.localSupportReference()
      this.persist(attempt)
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    this.applyCheckout(attempt, checkout)
    const owned = await this.queryOwnedStatus(attempt)
    if (!this.saleAllowed()) return { kind: 'temporarily_unavailable', retryable: true }
    if (!owned || owned.state !== 'checkout_ready' || !owned.checkout_url ||
      Date.parse(owned.checkout_expires_at) <= this.dependencies.now() ||
      !validateCheckoutUrl(owned.checkout_url, this.dependencies.checkoutHosts)) {
      this.markLocalFailure(attempt)
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    try {
      await this.admittedDeadline(SHELL_DEADLINE_MS, () => this.dependencies.openExternal(owned.checkout_url!))
    } catch {
      if (!this.saleAllowed()) return { kind: 'temporarily_unavailable', retryable: true }
      this.markLocalFailure(attempt)
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    this.schedulePoll(attempt)
    return { kind: 'started', purchaseAttemptId: checkout.purchase_attempt_id }
  }

  async resume(): Promise<PurchasePublicState | null> {
    if (this.admissionSealed) return null
    if (!this.saleAllowed()) {
      const accountBinding = this.dependencies.accountBinding()
      const legacy = accountBinding ? this.dependencies.store.read(accountBinding) : null
      // A pre-POST attempt belongs to the obsolete product and has no remote
      // object to reconcile. Quarantine it locally without any network effect.
      if (accountBinding && legacy && !legacy.purchaseAttemptId) {
        this.dependencies.store.clear(accountBinding)
        return null
      }
      return this.publicState()
    }
    if (this.resumeFlight) return this.resumeFlight
    this.resumeFlight = this.resumeOnce().finally(() => {
      this.resumeFlight = null
    })
    return this.resumeFlight
  }

  private async resumeOnce(): Promise<PurchasePublicState | null> {
    const accountBinding = this.dependencies.accountBinding()
    if (!accountBinding) return null
    const attempt = this.dependencies.store.read(accountBinding)
    if (!attempt) return null
    if (!attempt.purchaseAttemptId) {
      try {
        const checkout = parseCheckout(await this.admittedDeadline(POST_DEADLINE_MS, (signal) =>
          this.dependencies.api.createPackCheckout({
            idempotencyKey: attempt.idempotencyKey,
            ifMatch: attempt.catalogEtag
          }, signal)))
        this.applyCheckout(attempt, checkout)
      } catch (error) {
        if (this.admissionSealed || !this.saleAllowed()) return this.publicState()
        if (isCatalogChanged(error)) {
          this.dependencies.store.clear(accountBinding)
          return this.publicState()
        }
        this.markTransportError(attempt)
        return this.publicState()
      }
    }
    await this.queryOwnedStatus(attempt)
    this.schedulePoll(attempt)
    return this.publicState()
  }

  async recheck(): Promise<PurchasePublicState | null> {
    if (this.admissionSealed || !this.saleAllowed()) return this.publicState()
    const attempt = this.currentAttempt()
    if (!attempt?.purchaseAttemptId) return this.publicState()
    attempt.watcher = 'active'
    attempt.localSupportReference = null
    this.persist(attempt)
    await this.queryOwnedStatus(attempt)
    this.schedulePoll(attempt)
    return this.publicState()
  }

  observeReturn(): Promise<PurchasePublicState | null> {
    return this.recheck()
  }

  async reopenCheckout(): Promise<BillingEditionResult> {
    if (this.admissionSealed || !this.saleAllowed()) {
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    if (this.reopenFlight) return this.reopenFlight
    this.reopenFlight = this.reopenCheckoutOnce().finally(() => {
      this.reopenFlight = null
    })
    return this.reopenFlight
  }

  private async reopenCheckoutOnce(): Promise<BillingEditionResult> {
    const attempt = this.currentAttempt()
    if (!attempt?.purchaseAttemptId) return { kind: 'temporarily_unavailable', retryable: true }
    const owned = await this.queryOwnedStatus(attempt)
    if (!this.saleAllowed()) return { kind: 'temporarily_unavailable', retryable: true }
    if (!owned || owned.state !== 'checkout_ready' || !owned.checkout_url ||
      Date.parse(owned.checkout_expires_at) <= this.dependencies.now() ||
      !validateCheckoutUrl(owned.checkout_url, this.dependencies.checkoutHosts)) {
      this.markLocalFailure(attempt)
      return { kind: 'temporarily_unavailable', retryable: true }
    }
    try {
      await this.admittedDeadline(SHELL_DEADLINE_MS, () => this.dependencies.openExternal(owned.checkout_url!))
      return { kind: 'started', purchaseAttemptId: attempt.purchaseAttemptId }
    } catch {
      if (!this.saleAllowed()) return { kind: 'temporarily_unavailable', retryable: true }
      this.markLocalFailure(attempt)
      return { kind: 'temporarily_unavailable', retryable: true }
    }
  }

  async openLegalDocument(kind: LegalDocument['kind'], version: string): Promise<boolean> {
    if (this.admissionSealed || !this.saleAllowed()) return false
    const document = [...this.snapshots.values()]
      .flatMap((snapshot) => snapshot.legalDocuments)
      .find((candidate) => candidate.kind === kind && candidate.version === version)
    if (!document) return false
    try {
      const url = new URL(document.url)
      if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' ||
        url.origin !== new URL(this.dependencies.apiOrigin).origin) return false
      await this.admittedDeadline(SHELL_DEADLINE_MS, () => this.dependencies.openExternal(url.toString()))
      return true
    } catch {
      return false
    }
  }

  publicState(): PurchasePublicState | null {
    const attempt = this.currentAttempt()
    if (!attempt) return null
    return {
      purchaseAttemptId: attempt.purchaseAttemptId,
      state: attempt.state,
      watcher: attempt.watcher,
      amountJpy: attempt.amountJpy,
      creditSen: attempt.creditSen,
      priceVersion: attempt.priceVersion,
      checkoutExpiresAt: attempt.checkoutExpiresAt,
      paidAt: attempt.paidAt,
      creditedAt: attempt.creditedAt,
      supportReference: attempt.supportReference,
      localSupportReference: attempt.localSupportReference
    }
  }

  updateWatcherClock(): void {
    if (this.admissionSealed) return
    const attempt = this.currentAttempt()
    if (!attempt || isTerminalPurchaseState(attempt.state)) return
    const elapsed = Math.max(0, this.dependencies.now() - attempt.createdAt)
    attempt.watcher = elapsed >= PAUSED_MS
      ? 'monitoring_paused'
      : elapsed >= DELAYED_MS
        ? 'delayed'
        : 'active'
    this.persist(attempt)
    if (attempt.watcher === 'monitoring_paused') this.clearPoll()
  }

  dispose(): void {
    this.admissionSealed = true
    this.admissionGeneration++
    for (const operation of this.activeOperations) operation.abort()
    this.clearPoll()
  }

  /** A new signed-in account lifecycle may admit purchase effects after logout completed. */
  openAdmission(): void {
    if (!this.admissionSealed) return
    this.admissionGeneration++
    this.admissionSealed = false
  }

  private saleAllowed(): boolean {
    return this.dependencies.saleAllowed()
  }

  /** AP-94 (C-6): 復旧待ちの購入試行が存在するか(recovery_pending の根拠)。 */
  hasPendingAttempt(): boolean {
    return this.currentAttempt() !== null
  }

  private currentAttempt(): PersistedPurchaseAttempt | null {
    const accountBinding = this.dependencies.accountBinding()
    return accountBinding ? this.dependencies.store.read(accountBinding) : null
  }

  private applyCheckout(attempt: PersistedPurchaseAttempt, checkout: ReturnType<typeof parseCheckout>): void {
    attempt.purchaseAttemptId = checkout.purchase_attempt_id
    attempt.checkoutExpiresAt = checkout.checkout_expires_at
    attempt.state = 'checkout_ready'
    attempt.amountJpy = checkout.amount_jpy
    attempt.creditSen = checkout.credit_sen
    attempt.priceVersion = checkout.price_version
    attempt.watcher = 'active'
    this.persist(attempt)
  }

  private async queryOwnedStatus(attempt: PersistedPurchaseAttempt): Promise<PurchaseStatusWire | null> {
    if (!this.saleAllowed()) return null
    if (!attempt.purchaseAttemptId) return null
    const attemptId = attempt.purchaseAttemptId
    if (this.ownedStatusFlight?.attemptId === attemptId) return this.ownedStatusFlight.promise
    const promise = this.queryOwnedStatusOnce(attempt).finally(() => {
      if (this.ownedStatusFlight?.promise === promise) this.ownedStatusFlight = null
    })
    this.ownedStatusFlight = { attemptId, promise }
    return promise
  }

  private async queryOwnedStatusOnce(attempt: PersistedPurchaseAttempt): Promise<PurchaseStatusWire | null> {
    if (this.admissionSealed || !this.saleAllowed()) return null
    if (!attempt.purchaseAttemptId) return null
    try {
      const status = parseStatus(
        await this.admittedDeadline(GET_DEADLINE_MS, (signal) =>
          this.dependencies.api.getPurchaseStatus(attempt.purchaseAttemptId!, signal)),
        attempt.purchaseAttemptId
      )
      attempt.state = status.state
      attempt.checkoutExpiresAt = status.checkout_expires_at
      attempt.amountJpy = status.amount_jpy
      attempt.creditSen = status.credit_sen
      attempt.priceVersion = status.price_version
      attempt.paidAt = status.paid_at
      attempt.creditedAt = status.credited_at
      attempt.supportReference = status.support_reference
      attempt.localSupportReference = null
      attempt.pollAttempt += 1
      if (isTerminalPurchaseState(status.state)) {
        attempt.watcher = 'idle'
        this.clearPoll()
      }
      this.persist(attempt)
      if (status.state === 'credited' && !attempt.creditedNotified) {
        await this.dependencies.onCredited(attempt.purchaseAttemptId)
        attempt.creditedNotified = true
        this.persist(attempt)
      }
      return status
    } catch (error) {
      if (this.admissionSealed || !this.saleAllowed()) return null
      if (error instanceof PurchaseHttpError &&
        (error.status === 429 || error.status === 503) &&
        Number.isInteger(error.retryAfterSeconds) &&
        error.retryAfterSeconds! >= 1 && error.retryAfterSeconds! <= 300) {
        this.retryAfterFloorMs = error.retryAfterSeconds! * 1_000
        attempt.pollAttempt += 1
        this.updateWatcherClockFor(attempt)
        this.persist(attempt)
        return null
      }
      this.markTransportError(attempt)
      return null
    }
  }

  private async admittedDeadline<T>(
    milliseconds: number,
    operation: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (this.admissionSealed || !this.saleAllowed()) throw new Error('purchase_admission_sealed')
    const generation = this.admissionGeneration
    const controller = new AbortController()
    this.activeOperations.add(controller)
    try {
      const value = await deadline(milliseconds, operation, controller)
      if (this.admissionSealed || !this.saleAllowed() || generation !== this.admissionGeneration) {
        throw new Error('purchase_admission_sealed')
      }
      return value
    } finally {
      this.activeOperations.delete(controller)
    }
  }

  private markTransportError(attempt: PersistedPurchaseAttempt): void {
    attempt.watcher = 'transport_error'
    attempt.localSupportReference ??= this.dependencies.localSupportReference()
    this.persist(attempt)
  }

  private markLocalFailure(attempt: PersistedPurchaseAttempt): void {
    this.markTransportError(attempt)
  }

  private persist(attempt: PersistedPurchaseAttempt): void {
    if (this.admissionSealed) return
    this.dependencies.store.write(attempt)
    const state = this.publicState()
    if (state) this.dependencies.onState?.(state)
  }

  private schedulePoll(attempt: PersistedPurchaseAttempt): void {
    if (this.admissionSealed || !this.saleAllowed() || !attempt.purchaseAttemptId || isTerminalPurchaseState(attempt.state) ||
      attempt.watcher === 'monitoring_paused' || attempt.watcher === 'transport_error' || this.pollTimer) return
    this.updateWatcherClock()
    const current = this.currentAttempt()
    if (!current || current.watcher === 'monitoring_paused') return
    const base = POLL_DELAYS_MS[Math.min(current.pollAttempt, POLL_DELAYS_MS.length - 1)]
    const jitter = 0.8 + 0.4 * Math.min(1, Math.max(0, this.dependencies.random()))
    const delay = Math.max(Math.round(base * jitter), this.retryAfterFloorMs)
    this.retryAfterFloorMs = 0
    const schedule = this.dependencies.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
    this.pollTimer = schedule(() => {
      this.pollTimer = null
      void this.recheck()
    }, delay)
    this.pollTimer.unref?.()
  }

  private clearPoll(): void {
    if (!this.pollTimer) return
    const clear = this.dependencies.clearTimer ?? clearTimeout
    clear(this.pollTimer)
    this.pollTimer = null
  }

  private updateWatcherClockFor(attempt: PersistedPurchaseAttempt): void {
    const elapsed = Math.max(0, this.dependencies.now() - attempt.createdAt)
    attempt.watcher = elapsed >= PAUSED_MS
      ? 'monitoring_paused'
      : elapsed >= DELAYED_MS
        ? 'delayed'
        : 'active'
  }
}
