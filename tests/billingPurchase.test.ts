import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  CommercialPurchaseCoordinator,
  MemoryPurchaseStore,
  PurchaseHttpError,
  type PersistedPurchaseAttempt,
  type PurchaseApiPort,
  type PurchaseStatusWire
} from '../src/main/commercial/billing/purchaseCoordinator'
import {
  commercialQuotaMoneySnapshot,
  createCommercialBillingEventPublisher,
  wakeRelayAfterCredited
} from '../src/main/commercial/billing/creditRelayBridge'
import { SafeStoragePurchaseStore } from '../src/main/commercial/billing/purchaseStore'

const legal = [
  'commercial_transactions', 'terms', 'privacy', 'refund_policy'
].map((kind) => ({
  kind,
  version: '2026-08-20',
  sha256: 'a'.repeat(64),
  url: `https://api.example.test/legal/${kind}`
}))

const catalog = {
  price_version: 'v1',
  products: [{
    kind: 'pack', plan_key: null, price_version: 'v1', amount_jpy: 1000,
    sen: 100000, currency: 'jpy', credit_expires_in_days: 180,
    recurring: false, transferable: false, cash_redeemable: false,
    tax_treatment: 'tax_included',
    estimated_seconds_by_mode: { listen: 6000, consecutive: 3000, simul: 2000 },
    estimate_rate_card_version: 'v1', estimate_computed_at: '2026-08-20T00:00:00Z'
  }],
  legal_documents: legal
}

const checkout = {
  purchase_attempt_id: 'pur_0123456789abcdef', state: 'checkout_ready',
  checkout_url: 'https://checkout.stripe.com/c/pay/test', amount_jpy: 1000,
  currency: 'jpy', credit_sen: 100000, price_version: 'v1',
  checkout_expires_at: '2026-08-21T01:00:00Z', created_at: '2026-08-21T00:00:00Z'
}

const status = (state: PurchaseStatusWire['state']): PurchaseStatusWire => ({
  purchase_attempt_id: checkout.purchase_attempt_id,
  state,
  checkout_url: state === 'checkout_ready' ? checkout.checkout_url : null,
  amount_jpy: 1000,
  currency: 'jpy',
  credit_sen: 100000,
  price_version: 'v1',
  checkout_expires_at: checkout.checkout_expires_at,
  paid_at: state === 'credited' ? '2026-08-21T00:01:00Z' : null,
  credited_at: state === 'credited' ? '2026-08-21T00:01:05Z' : null,
  updated_at: '2026-08-21T00:01:05Z',
  support_reference: state === 'needs_review' ? 'psr_safe_123' : null
})

function fixture(overrides: Partial<PurchaseApiPort> = {}) {
  const api: PurchaseApiPort = {
    getCatalog: vi.fn().mockResolvedValue({ etag: '"catalog-v1"', body: catalog }),
    createPackCheckout: vi.fn().mockResolvedValue(checkout),
    getPurchaseStatus: vi.fn().mockResolvedValue(status('checkout_ready')),
    ...overrides
  }
  const opened: string[] = []
  const credited = vi.fn()
  let now = Date.parse('2026-08-21T00:00:30Z')
  let key = 0
  const coordinator = new CommercialPurchaseCoordinator({
    api,
    store: new MemoryPurchaseStore(),
    accountBinding: () => 'acct_hmac_A',
    apiOrigin: 'https://api.example.test',
    checkoutHosts: ['checkout.stripe.com'],
    openExternal: async (url) => { opened.push(url) },
    now: () => now,
    random: () => 0.5,
    idempotencyKey: () => `key_${++key}`,
    localSupportReference: () => 'loc_01234567-89ab-cdef-0123-456789abcdef',
    saleAllowed: () => true,
    onCredited: credited
  })
  return {
    api, opened, credited, coordinator,
    dependencies: coordinator.dependencies,
    advance: (ms: number) => { now += ms }
  }
}

function persistedAttempt(overrides: Partial<PersistedPurchaseAttempt> = {}): PersistedPurchaseAttempt {
  return {
    accountBinding: 'acct_hmac_A',
    purchaseAttemptId: null,
    idempotencyKey: 'key_existing',
    catalogEtag: '"catalog-v1"',
    catalogSnapshotHash: 'a'.repeat(64),
    createdAt: Date.parse('2026-08-21T00:00:00Z'),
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
    creditedNotified: false,
    ...overrides
  }
}

describe('S38-4 / T103 Commercial purchase coordinator', () => {
  it('正式販売OFFは保存済みpre-POST attemptをローカル隔離し、全外部効果を0にする', async () => {
    const store = new MemoryPurchaseStore()
    store.write(persistedAttempt())
    const f = fixture()
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies,
      store,
      saleAllowed: () => false
    })

    await expect(coordinator.resume()).resolves.toBeNull()
    await expect(coordinator.loadCatalog()).rejects.toThrow('commercial_live_sale_disabled')
    await expect(coordinator.confirm('legacy-catalog')).resolves.toEqual({
      kind: 'temporarily_unavailable', retryable: true
    })
    await expect(coordinator.recheck()).resolves.toBeNull()
    await expect(coordinator.reopenCheckout()).resolves.toEqual({
      kind: 'temporarily_unavailable', retryable: true
    })

    expect(store.read('acct_hmac_A')).toBeNull()
    expect(f.api.getCatalog).not.toHaveBeenCalled()
    expect(f.api.createPackCheckout).not.toHaveBeenCalled()
    expect(f.api.getPurchaseStatus).not.toHaveBeenCalled()
    expect(f.opened).toEqual([])
  })

  it('購入status待ち中に販売authorityが失効したらbrowserと後続effectを閉じる', async () => {
    let releaseStatus!: (value: PurchaseStatusWire) => void
    const pendingStatus = new Promise<PurchaseStatusWire>((resolve) => { releaseStatus = resolve })
    const f = fixture({ getPurchaseStatus: vi.fn().mockReturnValue(pendingStatus) })
    let saleAllowed = true
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies,
      saleAllowed: () => saleAllowed
    })
    const snapshot = await coordinator.loadCatalog()
    const pending = coordinator.confirm(snapshot.catalogSnapshotId)
    await vi.waitFor(() => expect(f.api.getPurchaseStatus).toHaveBeenCalledTimes(1))

    saleAllowed = false
    releaseStatus(status('checkout_ready'))

    await expect(pending).resolves.toEqual({ kind: 'temporarily_unavailable', retryable: true })
    expect(f.opened).toEqual([])
    expect(f.credited).not.toHaveBeenCalled()
  })

  it('strong ETagをIf-Matchへ送り、412はcatalog_changedでattemptを作らない', async () => {
    const f = fixture({ createPackCheckout: vi.fn().mockRejectedValue(new PurchaseHttpError(412, 'catalog_changed')) })
    const snapshot = await f.coordinator.loadCatalog()
    expect(await f.coordinator.confirm(snapshot.catalogSnapshotId)).toEqual({ kind: 'catalog_changed', snapshot: expect.anything() })
    expect(f.api.createPackCheckout).toHaveBeenCalledWith(expect.objectContaining({ ifMatch: '"catalog-v1"' }), expect.any(AbortSignal))
    expect(f.coordinator.publicState()).toBeNull()
  })

  it('catalogの価格判断metadataを欠落なくpresentationへ固定する', async () => {
    const f = fixture()
    await expect(f.coordinator.loadCatalog()).resolves.toMatchObject({
      product: {
        amountJpy: 1000, creditSen: 100000, creditExpiresInDays: 180,
        recurring: false, taxTreatment: 'tax_included',
        estimatedSecondsByMode: { listen: 6000, consecutive: 3000, simul: 2000 },
        estimateComputedAt: '2026-08-20T00:00:00Z'
      }
    })
  })

  it('launch mode setはlisten/consecutive/simul完全一致でexperimental追加も拒否する', async () => {
    const body = structuredClone(catalog)
    body.products[0].estimated_seconds_by_mode = {
      ...body.products[0].estimated_seconds_by_mode,
      experimental: 1
    } as never
    const f = fixture({ getCatalog: vi.fn().mockResolvedValue({ etag: '"catalog-v1"', body }) })
    await expect(f.coordinator.loadCatalog()).rejects.toThrow('invalid_catalog')
  })

  it('confirm二重押下は1 intent/1 key/owned GET/1 browser openへ収束する', async () => {
    const f = fixture()
    const snapshot = await f.coordinator.loadCatalog()
    const [a, b] = await Promise.all([
      f.coordinator.confirm(snapshot.catalogSnapshotId),
      f.coordinator.confirm(snapshot.catalogSnapshotId)
    ])
    expect(a).toEqual(b)
    expect(f.api.createPackCheckout).toHaveBeenCalledTimes(1)
    expect(f.api.getPurchaseStatus).toHaveBeenCalledTimes(1)
    expect(f.opened).toEqual([checkout.checkout_url])
    expect(JSON.stringify(f.coordinator.publicState())).not.toMatch(/checkout\.stripe|key_1/u)
  })

  it('dispose seals total purchase admission, aborts pending POST, and prevents late browser effect until explicit new lifecycle', async () => {
    let postSignal: AbortSignal | undefined
    const createPackCheckout = vi.fn(async (_request, signal: AbortSignal) => {
      postSignal = signal
      return await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    })
    const f = fixture({ createPackCheckout })
    const snapshot = await f.coordinator.loadCatalog()
    const pending = f.coordinator.confirm(snapshot.catalogSnapshotId)
    await vi.waitFor(() => expect(createPackCheckout).toHaveBeenCalledOnce())
    f.coordinator.dispose()
    await expect(pending).resolves.toEqual({ kind: 'temporarily_unavailable', retryable: true })
    expect(postSignal?.aborted).toBe(true)
    expect(f.opened).toEqual([])
    await expect(f.coordinator.confirm(snapshot.catalogSnapshotId))
      .resolves.toEqual({ kind: 'temporarily_unavailable', retryable: true })
    expect(createPackCheckout).toHaveBeenCalledOnce()

    f.coordinator.openAdmission()
    await expect(f.coordinator.loadCatalog()).resolves.toMatchObject({ product: { amountJpy: 1000 } })
  })

  it.each(['confirm', 'reopen', 'legal'] as const)('%sのopenExternalがnever-resolveでも10秒でcallerを解放しlate settlementを無視する', async (operation) => {
    vi.useFakeTimers()
    try {
      let settle!: () => void
      const never = new Promise<void>((resolve) => { settle = resolve })
      const openExternal = operation === 'confirm'
        ? vi.fn().mockReturnValue(never)
        : vi.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(never)
      const f = fixture()
      const coordinator = new CommercialPurchaseCoordinator({ ...f.dependencies, openExternal })
      const snapshot = await coordinator.loadCatalog()
      let pending: Promise<unknown>
      if (operation === 'confirm') {
        pending = coordinator.confirm(snapshot.catalogSnapshotId)
      } else {
        await coordinator.confirm(snapshot.catalogSnapshotId)
        if (operation === 'reopen') pending = coordinator.reopenCheckout()
        else pending = coordinator.openLegalDocument('terms', '2026-08-20')
      }
      await vi.advanceTimersByTimeAsync(10_000)
      await expect(pending!).resolves.toEqual(operation === 'legal'
        ? false
        : { kind: 'temporarily_unavailable', retryable: true })
      const stateAtDeadline = coordinator.publicState()
      settle()
      await vi.runAllTicks()
      expect(coordinator.publicState()).toEqual(stateAtDeadline)
      coordinator.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('POST response lossはsame key+元ETagで回収し、自動browser openしない', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(checkout)
    const f = fixture({ createPackCheckout: create })
    const snapshot = await f.coordinator.loadCatalog()
    await expect(f.coordinator.confirm(snapshot.catalogSnapshotId)).resolves.toEqual({ kind: 'temporarily_unavailable', retryable: true })
    await f.coordinator.resume()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: 'key_1', ifMatch: '"catalog-v1"' })
    expect(create.mock.calls[1]?.[0]).toMatchObject({ idempotencyKey: 'key_1', ifMatch: '"catalog-v1"' })
    expect(f.opened).toEqual([])
  })

  it('restart recoveryは自動openせず、明示reopenごとowned GET合格後だけ開く', async () => {
    const store = new MemoryPurchaseStore()
    const base = fixture()
    const first = new CommercialPurchaseCoordinator({ ...base.dependencies, store })
    const snapshot = await first.loadCatalog()
    await first.confirm(snapshot.catalogSnapshotId)
    const restarted = new CommercialPurchaseCoordinator({ ...base.dependencies, store })
    await restarted.resume()
    expect(base.opened).toHaveLength(1)
    await restarted.reopenCheckout()
    expect(base.opened).toHaveLength(2)
    expect(base.api.getPurchaseStatus).toHaveBeenCalledTimes(3)
  })

  it('return/focusはowned status queryのtriggerだけで、creditedを捏造しない', async () => {
    const f = fixture({ getPurchaseStatus: vi.fn().mockResolvedValue(status('payment_processing')) })
    const snapshot = await f.coordinator.loadCatalog()
    await f.coordinator.confirm(snapshot.catalogSnapshotId)
    await f.coordinator.observeReturn()
    expect(f.coordinator.publicState()?.state).toBe('payment_processing')
    expect(f.credited).not.toHaveBeenCalled()
  })

  it('server credited transitionだけquota/wake callbackを1回発火しduplicate pollで増えない', async () => {
    const get = vi.fn()
      .mockResolvedValueOnce(status('checkout_ready'))
      .mockResolvedValue(status('credited'))
    const f = fixture({ getPurchaseStatus: get })
    const snapshot = await f.coordinator.loadCatalog()
    await f.coordinator.confirm(snapshot.catalogSnapshotId)
    await f.coordinator.recheck()
    await f.coordinator.recheck()
    expect(f.credited).toHaveBeenCalledTimes(1)
    expect(f.coordinator.publicState()?.state).toBe('credited')
  })

  it('credited markerはcallback成功後だけdurableにし、失敗後の再照会で回収する', async () => {
    const store = new MemoryPurchaseStore()
    const callback = vi.fn()
      .mockRejectedValueOnce(new Error('crash-before-wake'))
      .mockResolvedValueOnce(undefined)
    const f = fixture({ getPurchaseStatus: vi.fn().mockResolvedValue(status('credited')) })
    const coordinator = new CommercialPurchaseCoordinator({ ...f.dependencies, store, onCredited: callback })
    const snapshot = await coordinator.loadCatalog()
    await coordinator.confirm(snapshot.catalogSnapshotId)
    expect(store.read('acct_hmac_A')?.creditedNotified).toBe(false)
    await coordinator.recheck()
    expect(callback).toHaveBeenCalledTimes(2)
    expect(store.read('acct_hmac_A')?.creditedNotified).toBe(true)
  })

  it('resume/recheck/return/pollの同時owned GETをsingle-flightへ収束する', async () => {
    let release!: (value: PurchaseStatusWire) => void
    const pending = new Promise<PurchaseStatusWire>((resolve) => { release = resolve })
    const get = vi.fn().mockReturnValue(pending)
    const f = fixture({ getPurchaseStatus: get })
    const snapshot = await f.coordinator.loadCatalog()
    const confirm = f.coordinator.confirm(snapshot.catalogSnapshotId)
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    release(status('checkout_ready'))
    await confirm
    get.mockClear()
    let releaseSecond!: (value: PurchaseStatusWire) => void
    get.mockReturnValue(new Promise<PurchaseStatusWire>((resolve) => { releaseSecond = resolve }))
    const queries = [f.coordinator.resume(), f.coordinator.recheck(), f.coordinator.observeReturn()]
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    releaseSecond(status('payment_processing'))
    await Promise.all(queries)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('URLのscheme/userinfo/port/subdomainを各open時に拒否する', async () => {
    for (const url of [
      'http://checkout.stripe.com/x',
      'https://user@checkout.stripe.com/x',
      'https://checkout.stripe.com:444/x',
      'https://checkout.stripe.com.attacker.invalid/x'
    ]) {
      const get = vi.fn().mockResolvedValue({ ...status('checkout_ready'), checkout_url: url })
      const f = fixture({ getPurchaseStatus: get })
      const snapshot = await f.coordinator.loadCatalog()
      const result = await f.coordinator.confirm(snapshot.catalogSnapshotId)
      expect(result).toEqual({ kind: 'temporarily_unavailable', retryable: true })
      expect(f.opened).toEqual([])
      expect(f.coordinator.publicState()?.localSupportReference).toMatch(/^loc_/u)
    }
  })

  it('legal 4種はHTTPS/API origin/version/hashを検証し、欠落をfail-closeする', async () => {
    for (const bad of [
      { ...catalog, legal_documents: legal.slice(0, 3) },
      { ...catalog, legal_documents: legal.map((doc, i) => i === 0 ? { ...doc, url: 'https://evil.invalid/x' } : doc) },
      { ...catalog, legal_documents: legal.map((doc, i) => i === 0 ? { ...doc, sha256: 'raw' } : doc) }
    ]) {
      const f = fixture({ getCatalog: vi.fn().mockResolvedValue({ etag: '"catalog-v1"', body: bad }) })
      await expect(f.coordinator.loadCatalog()).rejects.toThrow('invalid_catalog')
    }
  })

  it('15分pause後もsame attemptを保持しmanual recheckでnew keyを作らない', async () => {
    const f = fixture({ getPurchaseStatus: vi.fn().mockResolvedValue(status('payment_processing')) })
    const snapshot = await f.coordinator.loadCatalog()
    await f.coordinator.confirm(snapshot.catalogSnapshotId)
    f.advance(15 * 60_000 + 1)
    f.coordinator.updateWatcherClock()
    expect(f.coordinator.publicState()?.watcher).toBe('monitoring_paused')
    await f.coordinator.recheck()
    expect(f.api.createPackCheckout).toHaveBeenCalledTimes(1)
    expect(f.coordinator.publicState()?.purchaseAttemptId).toBe(checkout.purchase_attempt_id)
  })

  it('account bindingを跨いでactive attemptを漏らさない', async () => {
    let account = 'acct_A'
    const f = fixture()
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies,
      accountBinding: () => account
    })
    const snapshot = await coordinator.loadCatalog()
    await coordinator.confirm(snapshot.catalogSnapshotId)
    account = 'acct_B'
    expect(coordinator.publicState()).toBeNull()
    await coordinator.resume()
    expect(f.api.getPurchaseStatus).toHaveBeenCalledTimes(1)
  })

  it.each([
    [1, 3_000],
    [300, 300_000]
  ])('429/503 Retry-After=%ssを次回pollの下限にする', async (retryAfter, expectedDelay) => {
    const f = fixture()
    const store = new MemoryPurchaseStore()
    store.write({
      accountBinding: 'acct_hmac_A', purchaseAttemptId: checkout.purchase_attempt_id,
      idempotencyKey: 'key_1', catalogEtag: '"catalog-v1"', catalogSnapshotHash: 'a'.repeat(64),
      createdAt: Date.parse('2026-08-21T00:00:00Z'), checkoutExpiresAt: checkout.checkout_expires_at,
      state: 'payment_processing', watcher: 'active', pollAttempt: 0,
      amountJpy: 1000, creditSen: 100000, priceVersion: 'v1', paidAt: null, creditedAt: null,
      supportReference: null, localSupportReference: null, creditedNotified: false
    })
    const delays: number[] = []
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies,
      store,
      api: { ...f.api, getPurchaseStatus: vi.fn().mockRejectedValue(new PurchaseHttpError(503, 'server_unavailable', retryAfter)) },
      setTimer: (() => {
        return ((_callback: () => void, delay: number) => {
          delays.push(delay)
          return { unref: () => undefined } as ReturnType<typeof setTimeout>
        })
      })()
    })
    await coordinator.resume()
    expect(delays).toEqual([expectedDelay])
    expect(coordinator.publicState()?.watcher).toBe('active')
  })

  it.each([undefined, 0, 301])('Retry-After=%sはcontract errorで自動retryしない', async (retryAfter) => {
    const f = fixture()
    const store = new MemoryPurchaseStore()
    store.write({
      accountBinding: 'acct_hmac_A', purchaseAttemptId: checkout.purchase_attempt_id,
      idempotencyKey: 'key_1', catalogEtag: '"catalog-v1"', catalogSnapshotHash: 'a'.repeat(64),
      createdAt: Date.parse('2026-08-21T00:00:00Z'), checkoutExpiresAt: checkout.checkout_expires_at,
      state: 'payment_processing', watcher: 'active', pollAttempt: 0,
      amountJpy: 1000, creditSen: 100000, priceVersion: 'v1', paidAt: null, creditedAt: null,
      supportReference: null, localSupportReference: null, creditedNotified: false
    })
    const schedule = vi.fn()
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies,
      store,
      api: { ...f.api, getPurchaseStatus: vi.fn().mockRejectedValue(new PurchaseHttpError(429, 'rate_limited', retryAfter)) },
      setTimer: schedule
    })
    await coordinator.resume()
    expect(schedule).not.toHaveBeenCalled()
    expect(coordinator.publicState()?.watcher).toBe('transport_error')
  })

  it.each([[0, 2_400], [1, 3_600]])('poll jitter r=%sは±20%%へclampする', async (random, expectedDelay) => {
    const f = fixture()
    const store = new MemoryPurchaseStore()
    store.write({
      accountBinding: 'acct_hmac_A', purchaseAttemptId: checkout.purchase_attempt_id,
      idempotencyKey: 'key_1', catalogEtag: '"catalog-v1"', catalogSnapshotHash: 'a'.repeat(64),
      createdAt: Date.parse('2026-08-21T00:00:00Z'), checkoutExpiresAt: checkout.checkout_expires_at,
      state: 'payment_processing', watcher: 'active', pollAttempt: 0,
      amountJpy: 1000, creditSen: 100000, priceVersion: 'v1', paidAt: null, creditedAt: null,
      supportReference: null, localSupportReference: null, creditedNotified: false
    })
    const delays: number[] = []
    const coordinator = new CommercialPurchaseCoordinator({
      ...f.dependencies, store, random: () => random,
      api: { ...f.api, getPurchaseStatus: vi.fn().mockResolvedValue(status('payment_processing')) },
      setTimer: (_callback, delay) => {
        delays.push(delay)
        return { unref: () => undefined } as ReturnType<typeof setTimeout>
      }
    })
    await coordinator.resume()
    expect(delays).toEqual([expectedDelay])
  })
})

describe('S38-4 / T122 purchase resume recovery', () => {
  it('attemptId nullのresumeが412ならattemptをclearし、次のconfirmは新規購入として成功する', async () => {
    const store = new MemoryPurchaseStore()
    const create = vi.fn()
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockRejectedValueOnce(new PurchaseHttpError(412, 'catalog_changed'))
      .mockResolvedValueOnce(checkout)
    const f = fixture({ createPackCheckout: create })
    const coordinator = new CommercialPurchaseCoordinator({ ...f.dependencies, api: f.api, store })
    const firstSnapshot = await coordinator.loadCatalog()

    await expect(coordinator.confirm(firstSnapshot.catalogSnapshotId))
      .resolves.toEqual({ kind: 'temporarily_unavailable', retryable: true })
    expect(store.read('acct_hmac_A')?.purchaseAttemptId).toBeNull()

    await coordinator.resume()
    expect(store.read('acct_hmac_A')).toBeNull()

    const freshSnapshot = await coordinator.loadCatalog()
    await expect(coordinator.confirm(freshSnapshot.catalogSnapshotId))
      .resolves.toEqual({ kind: 'started', purchaseAttemptId: checkout.purchase_attempt_id })
    expect(create.mock.calls.map(([request]) => request.idempotencyKey)).toEqual(['key_1', 'key_1', 'key_2'])
    coordinator.dispose()
  })

  it('attemptId nullのresumeがネットワーク断ならtransport_errorとして同じattemptを保持する', async () => {
    const store = new MemoryPurchaseStore()
    store.write(persistedAttempt())
    const create = vi.fn().mockRejectedValue(new TypeError('network disconnected'))
    const f = fixture({ createPackCheckout: create })
    const coordinator = new CommercialPurchaseCoordinator({ ...f.dependencies, api: f.api, store })

    await coordinator.resume()

    expect(store.read('acct_hmac_A')).toMatchObject({
      purchaseAttemptId: null,
      idempotencyKey: 'key_existing',
      watcher: 'transport_error'
    })
    expect(create).toHaveBeenCalledWith(
      { idempotencyKey: 'key_existing', ifMatch: '"catalog-v1"' },
      expect.any(AbortSignal)
    )
  })

  it('POST応答喪失後のresumeは同一idempotencyKeyと元ETagで再送する', async () => {
    const store = new MemoryPurchaseStore()
    const create = vi.fn()
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(checkout)
    const f = fixture({ createPackCheckout: create })
    const coordinator = new CommercialPurchaseCoordinator({ ...f.dependencies, api: f.api, store })
    const snapshot = await coordinator.loadCatalog()

    await coordinator.confirm(snapshot.catalogSnapshotId)
    await coordinator.resume()

    expect(create.mock.calls.map(([request]) => request)).toEqual([
      { idempotencyKey: 'key_1', ifMatch: '"catalog-v1"' },
      { idempotencyKey: 'key_1', ifMatch: '"catalog-v1"' }
    ])
    expect(store.read('acct_hmac_A')?.purchaseAttemptId).toBe(checkout.purchase_attempt_id)
    coordinator.dispose()
  })

  it('credited attemptが永続化された再起動後も1回目のconfirmで新規購入を開始する', async () => {
    const store = new MemoryPurchaseStore()
    store.write(persistedAttempt({
      purchaseAttemptId: 'pur_previous_credited',
      checkoutExpiresAt: checkout.checkout_expires_at,
      state: 'credited',
      watcher: 'idle',
      amountJpy: 1000,
      creditSen: 100000,
      priceVersion: 'v1',
      paidAt: '2026-08-21T00:01:00Z',
      creditedAt: '2026-08-21T00:01:05Z',
      creditedNotified: true
    }))
    const getStatus = vi.fn()
      .mockResolvedValueOnce({
        ...status('credited'),
        purchase_attempt_id: 'pur_previous_credited'
      })
      .mockResolvedValueOnce(status('checkout_ready'))
    const f = fixture({ getPurchaseStatus: getStatus })
    const restarted = new CommercialPurchaseCoordinator({ ...f.dependencies, store })
    const snapshot = await restarted.loadCatalog()

    await expect(restarted.confirm(snapshot.catalogSnapshotId))
      .resolves.toEqual({ kind: 'started', purchaseAttemptId: checkout.purchase_attempt_id })
    expect(f.api.createPackCheckout).toHaveBeenCalledTimes(1)
    expect(f.api.getPurchaseStatus).toHaveBeenCalledTimes(2)
    expect(store.read('acct_hmac_A')?.purchaseAttemptId).toBe(checkout.purchase_attempt_id)
    restarted.dispose()
  })

  it('同時confirmはsingle-flightでPOSTを1本だけ送る', async () => {
    let release!: (value: typeof checkout) => void
    const pending = new Promise<typeof checkout>((resolve) => { release = resolve })
    const create = vi.fn().mockReturnValue(pending)
    const f = fixture({ createPackCheckout: create })
    const snapshot = await f.coordinator.loadCatalog()

    const confirmations = [
      f.coordinator.confirm(snapshot.catalogSnapshotId),
      f.coordinator.confirm(snapshot.catalogSnapshotId)
    ]
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    release(checkout)

    await expect(Promise.all(confirmations)).resolves.toEqual([
      { kind: 'started', purchaseAttemptId: checkout.purchase_attempt_id },
      { kind: 'started', purchaseAttemptId: checkout.purchase_attempt_id }
    ])
    expect(create).toHaveBeenCalledTimes(1)
    f.coordinator.dispose()
  })
})

describe('S39-7 / T103 credited relay bridge', () => {
  it('money/purchaseを種別ごとにdeep equal比較し、変化したsnapshotだけをpublishする', () => {
    const sink = vi.fn()
    const publisher = createCommercialBillingEventPublisher(sink)
    const moneyEvent = {
      type: 'money_snapshot' as const,
      money: {
        kind: 'commercial_balance' as const,
        balanceJpy: 1_000,
        estimatedSecondsByMode: { listen: 6000, consecutive: 3000, simul: 2000 },
        warnLevelByMode: { listen: null, consecutive: null, simul: null },
        freshness: { kind: 'fresh' as const, computedAt: '2026-08-21T00:00:00Z' }
      }
    }
    expect(publisher.publish(moneyEvent)).toBe(true)
    expect(publisher.publish(structuredClone(moneyEvent))).toBe(false)

    // The publisher owns the prior snapshot; mutating the caller's old object is still a change.
    moneyEvent.money.balanceJpy = 900
    expect(publisher.publish(moneyEvent)).toBe(true)
    expect(publisher.publish(structuredClone(moneyEvent))).toBe(false)

    const purchaseEvent = {
      type: 'purchase_status' as const,
      purchase: { purchaseAttemptId: 'pur_fixture', state: 'payment_processing', watcher: 'active' }
    }
    expect(publisher.publish(purchaseEvent)).toBe(true)
    expect(publisher.publish(structuredClone(purchaseEvent))).toBe(false)
    purchaseEvent.purchase.watcher = 'delayed'
    expect(publisher.publish(purchaseEvent)).toBe(true)
    expect(publisher.publish({ type: 'account_invalidated' })).toBe(true)
    expect(publisher.publish({ type: 'account_invalidated' })).toBe(true)
    expect(sink).toHaveBeenCalledTimes(6)
  })

  it('validated quotaをMoneySnapshotとしてpublishしてからowner attemptを1回だけwakeする', async () => {
    const money = commercialQuotaMoneySnapshot({ ok: true, value: {
      balanceJpy: 1000,
      estimatedSecondsByMode: { listen: 6000, consecutive: 3000, simul: 2000 },
      warnLevelByMode: { listen: null, consecutive: 20, simul: 5 },
      warnLevel: 20,
      computedAt: '2026-08-21T00:00:00Z'
    } })
    expect(money).toMatchObject({ kind: 'commercial_balance', balanceJpy: 1000 })
    expect(commercialQuotaMoneySnapshot({ ok: true, value: { balanceJpy: '1000' } })).toBeNull()
    const order: string[] = []
    await wakeRelayAfterCredited({
      refreshQuota: async () => { order.push('refresh'); return money! },
      publishMoneySnapshot: () => order.push('publish'),
      currentCloudAttempt: () => { order.push('owner'); return null },
      wakeQuotaRecovery: async () => { order.push('wake'); return false }
    })
    expect(order).toEqual(['refresh', 'publish', 'owner', 'wake'])
  })

  it('quota refresh後にfinalized currentCloudAttemptを1回だけ取得し同じsnapshotでwakeする', async () => {
    const attempt = { activeEpoch: 7 } as never
    const refreshQuota = vi.fn().mockResolvedValue(undefined)
    const currentCloudAttempt = vi.fn().mockReturnValue(attempt)
    const wakeQuotaRecovery = vi.fn().mockResolvedValue(true)
    await wakeRelayAfterCredited({ refreshQuota, currentCloudAttempt, wakeQuotaRecovery })
    expect(refreshQuota).toHaveBeenCalledTimes(1)
    expect(currentCloudAttempt).toHaveBeenCalledTimes(1)
    expect(wakeQuotaRecovery).toHaveBeenCalledWith(attempt)
  })

  it('cloudAttempt=nullでもcurrent/profileから再合成せずPOST wakeは不成立', async () => {
    const wakeQuotaRecovery = vi.fn().mockResolvedValue(false)
    await wakeRelayAfterCredited({
      refreshQuota: vi.fn().mockResolvedValue(undefined),
      currentCloudAttempt: vi.fn().mockReturnValue(null),
      wakeQuotaRecovery
    })
    expect(wakeQuotaRecovery).toHaveBeenCalledWith(null)
  })
})

describe('S38-4 / T103 encrypted purchase persistence', () => {
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`cipher:${Buffer.from(value).toString('base64')}`),
    decryptString: (value: Buffer) => Buffer.from(value.toString().slice('cipher:'.length), 'base64').toString()
  }

  function stored(accountHex: string, createdAt: number, state: PurchaseStatusWire['state'] | null) {
    return {
      accountBinding: `acct_${accountHex.repeat(64)}`,
      purchaseAttemptId: `pur_${accountHex.repeat(16)}`,
      idempotencyKey: `key_${accountHex}`,
      catalogEtag: '"catalog-v1"',
      catalogSnapshotHash: accountHex.repeat(64),
      createdAt,
      checkoutExpiresAt: checkout.checkout_expires_at,
      state,
      watcher: state === 'credited' || state === 'expired' ? 'idle' as const : 'active' as const,
      pollAttempt: 0,
      amountJpy: 1000,
      creditSen: 100000,
      priceVersion: 'v1',
      paidAt: state === 'credited' ? '2026-08-21T00:01:00Z' : null,
      creditedAt: state === 'credited' ? '2026-08-21T00:01:05Z' : null,
      supportReference: null,
      localSupportReference: null,
      creditedNotified: state === 'credited'
    }
  }

  it('raw fileへidempotency key・attempt・account bindingを平文保存しない', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-purchase-store-'))
    const path = join(dir, 'purchases.bin')
    try {
      const store = new SafeStoragePurchaseStore(path, safeStorage)
      const attempt = stored('a', 1, 'checkout_ready')
      store.write(attempt)
      const raw = readFileSync(path, 'utf8')
      expect(raw).not.toContain(attempt.idempotencyKey)
      expect(raw).not.toContain(attempt.purchaseAttemptId)
      expect(raw).not.toContain(attempt.accountBinding)
      expect(store.read(attempt.accountBinding)).toEqual(attempt)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('最大3 accountを保ち、4件目は最古のterminalだけをevictする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-purchase-store-'))
    const path = join(dir, 'purchases.bin')
    try {
      const store = new SafeStoragePurchaseStore(path, safeStorage)
      const oldestTerminal = stored('a', 1, 'credited')
      const activeB = stored('b', 2, 'checkout_ready')
      const activeC = stored('c', 3, 'payment_processing')
      const activeD = stored('d', 4, 'checkout_ready')
      for (const attempt of [oldestTerminal, activeB, activeC, activeD]) store.write(attempt)
      expect(store.read(oldestTerminal.accountBinding)).toBeNull()
      expect(store.read(activeB.accountBinding)).toEqual(activeB)
      expect(store.read(activeC.accountBinding)).toEqual(activeC)
      expect(store.read(activeD.accountBinding)).toEqual(activeD)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('3件すべてactiveなら4 account目をfail-closeする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-purchase-store-'))
    const path = join(dir, 'purchases.bin')
    try {
      const store = new SafeStoragePurchaseStore(path, safeStorage)
      for (const hex of ['a', 'b', 'c']) store.write(stored(hex, 1, 'checkout_ready'))
      expect(() => store.write(stored('d', 2, 'checkout_ready'))).toThrow('purchase_account_limit')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('safeStorage unavailable・truncated cipher・schema破損を空storeへ丸めずfail-closeする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-purchase-store-corrupt-'))
    const path = join(dir, 'purchases.bin')
    try {
      const unavailable = new SafeStoragePurchaseStore(path, { ...safeStorage, isEncryptionAvailable: () => false })
      expect(() => unavailable.read('acct_' + 'a'.repeat(64))).toThrow('purchase_store_unavailable')
      writeFileSync(path, 'truncated')
      expect(() => new SafeStoragePurchaseStore(path, safeStorage).read('acct_' + 'a'.repeat(64)))
        .toThrow('purchase_store_corrupt')
      writeFileSync(path, safeStorage.encryptString(JSON.stringify({ version: 1, attempts: [{}] })))
      expect(() => new SafeStoragePurchaseStore(path, safeStorage).read('acct_' + 'a'.repeat(64)))
        .toThrow('purchase_store_corrupt')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writeはtemp→fsync→rename後にtemp残骸を残さず再起動回収できる', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-purchase-store-atomic-'))
    const path = join(dir, 'purchases.bin')
    try {
      const attempt = stored('a', 1, 'checkout_ready')
      new SafeStoragePurchaseStore(path, safeStorage).write(attempt)
      expect(readdirSync(dir)).toEqual(['purchases.bin'])
      expect(new SafeStoragePurchaseStore(path, safeStorage).read(attempt.accountBinding)).toEqual(attempt)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
