import { describe, expect, it, vi } from 'vitest'
import { parseBillingBalance, parseBillingCatalog, tokenCount, usagePercent } from '../src/shared/billing/tokenBilling'
import { parseBillingAppToken, stripeBillingUrl } from '../src/main/commercial/billing/tokenConfig'
import { BillingRequestError, TokenBilling } from '../src/main/commercial/billing/tokenBilling'
import { TokenIntentStore } from '../src/main/commercial/billing/tokenIntentStore'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { billingBalanceFixture as balance } from './helpers/tokenBillingFixture'
const origin = 'https://abcdefghijklmnopqrst.supabase.co'
const config = { version: 1, mode: 'test', appId: 'jido', authUrl: origin, apiUrl: origin + '/functions/v1/billing', authKey: 'public' }
const token = (patch = {}) => 'billing_pk_test_' + Buffer.from(JSON.stringify({ ...config, ...patch })).toString('base64url')

describe('S38-U2 dedicated token billing trust boundaries', () => {
  it('accepts SDK test configuration only for the existing auth project', () => {
    expect(parseBillingAppToken(token(), origin)?.apiUrl).toBe(config.apiUrl)
    for (const patch of [{ version: 2 }, { mode: 'live' }, { authUrl: 'http://abcdefghijklmnopqrst.supabase.co' },
      { apiUrl: 'https://other.supabase.co/functions/v1/billing' }, { apiUrl: origin + '/functions/v1/billing/evil' },
      { apiUrl: origin + '/functions/v1/billing-other' }, { authKey: null }, { appId: '../jido' }]) {
      expect(parseBillingAppToken(token(patch), origin)).toBeNull()
    }
    expect(parseBillingAppToken(token(), 'https://zyxwvutsrqponmlkjihg.supabase.co')).toBeNull()
    expect(parseBillingAppToken(token().replace('pk_test', 'pk_live'), origin)).toBeNull()
  })
  it('allows only the exact Stripe host for the typed navigation intent', () => {
    for (const kind of ['checkout', 'portal'] as const) {
      const host = kind === 'checkout' ? 'checkout.stripe.com' : 'billing.stripe.com'
      expect(stripeBillingUrl(`https://${host}/session`, kind)).toBeTruthy()
      for (const url of [`http://${host}/`, `https://${host}.evil.test/`, `https://evil@${host}/`, `https://${host}:444/`, 'javascript:alert(1)']) {
        expect(stripeBillingUrl(url, kind)).toBeNull()
      }
    }
    expect(stripeBillingUrl('https://checkout.stripe.com/a', 'portal')).toBeNull()
  })
  it('rejects missing, negative, unsafe and incorrectly typed balance fields', () => {
    expect(parseBillingBalance(balance())).not.toBeNull()
    for (const section of ['monthly', 'prepaid'] as const) {
      for (const [field, value] of Object.entries(balance()[section])) {
        if (typeof value !== 'number') continue
        for (const bad of [undefined, -1, '0', 0.1, Number.MAX_SAFE_INTEGER + 1, NaN]) {
          const input = balance(); (input[section] as Record<string, unknown>)[field] = bad
          expect(parseBillingBalance(input), field).toBeNull()
        }
      }
    }
    expect(parseBillingBalance({ ...balance(), scale: 100 })).toBeNull()
    expect(parseBillingBalance({ ...balance(), rate: null })).toBeNull()
    expect(parseBillingBalance({ ...balance(), monthly: { ...balance().monthly, status: ['active'] } })).toBeNull()
  })
  it('does not invent catalog amounts and rejects incomplete products', () => {
    expect(parseBillingCatalog({ unit: 'token', scale: 10000, products: [{ sku: 'extra', mode: 'payment', source: 'prepaid', amount_jpy: 234, tokens_micro: 1230000, tokens: 123, monthly_uses: null, valid_days: 90, contract_version: 'token-v1' }] })?.products[0].amount_jpy).toBe(234)
    expect(parseBillingCatalog({ unit: 'token', scale: 10000, products: [{ sku: 'extra', mode: 'payment', amount_jpy: -1 }] })).toBeNull()
  })
  it('never displays positive sub-token remainder as zero or incomplete usage as 100%', () => {
    expect(tokenCount(1)).toBe('1未満')
    expect(tokenCount(0)).toBe('0')
    expect(tokenCount(123456789)).toBe('12,345')
    expect(usagePercent(999999, 1000000)).toBeLessThan(100)
  })
})

describe('S38-U2 purchase and explicit funding lifecycle', () => {
  it('does not acknowledge a different sku as the concurrently pending purchase', async () => {
    let finish!: (value: unknown) => void
    const request = vi.fn(() => new Promise(resolve => { finish = resolve }))
    const service = new TokenBilling({ request, open: async () => {}, enabled: () => true })
    const first = service.checkout('monthly')
    const second = service.checkout('extra')
    finish({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })
    expect(await second).toEqual({ ok: false, code: 'checkout_pending' })
    expect((await first).ok).toBe(true)
    expect(request).toHaveBeenCalledOnce()
    service.dispose()
  })
  it('reuses the key after response loss and joins concurrent checkout requests', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })
    const open = vi.fn().mockResolvedValue(undefined)
    const service = new TokenBilling({ request, open, enabled: () => true })
    expect((await service.checkout('extra')).ok).toBe(false)
    const results = await Promise.all([service.checkout('extra'), service.checkout('extra')])
    expect(results.every(r => r.ok)).toBe(true)
    expect(request.mock.calls[0][1].key).toBe(request.mock.calls[1][1].key)
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][1].body).toEqual({ sku: 'extra' })
    service.dispose()
  })
  it('defaults to monthly, selects prepaid only explicitly and resets on logout', async () => {
    const service = new TokenBilling({ request: async () => balance(), open: async () => {}, enabled: () => true })
    expect(service.source).toBe('monthly')
    expect((await service.selectSource('prepaid')).ok).toBe(false)
    await service.refresh()
    expect(service.source).toBe('monthly')
    expect((await service.selectSource('prepaid')).ok).toBe(true)
    expect(service.source).toBe('prepaid')
    service.dispose()
    expect(service.source).toBe('monthly')
  })
  it('polls finitely and focus cannot renew the purchase deadline', async () => {
    vi.useFakeTimers()
    const request = vi.fn(async (path: string) => path.endsWith('checkout') ? { id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' } : balance())
    const service = new TokenBilling({ request, open: async () => {}, enabled: () => true })
    await service.checkout('extra')
    for (let i = 0; i < 50; i++) { service.observeReturn(); await vi.advanceTimersByTimeAsync(10000) }
    const count = request.mock.calls.length
    await vi.advanceTimersByTimeAsync(600000)
    expect(request.mock.calls.length).toBe(count)
    expect(count).toBeLessThanOrEqual(14)
    expect(service.snapshot().watching).toBe(false)
    service.dispose(); vi.useRealTimers()
  })
})

describe('S38-U2 effect fencing and portal', () => {
  it('rejects invalid Stripe responses before opening either external intent', async () => {
    const open = vi.fn()
    for (const url of ['https://billing.stripe.com.evil.test/x', 'https://checkout.stripe.com.evil.test/x', 'http://checkout.stripe.com/x']) {
      const service = new TokenBilling({ enabled: () => true, request: async () => ({ id: 'cs_test', url }), open })
      expect((await service.checkout('extra')).ok).toBe(false)
      expect((await service.portal()).ok).toBe(false)
      service.dispose()
    }
    expect(open).not.toHaveBeenCalled()
  })
  it('opens portal only with the main-returned validated URL and sends no customer id', async () => {
    const request = vi.fn(async () => ({ url: 'https://billing.stripe.com/p/session/test' }))
    const open = vi.fn(async () => {})
    const service = new TokenBilling({ request, open, enabled: () => true })
    expect((await service.portal()).ok).toBe(true)
    expect(request).toHaveBeenCalledWith('/v1/portal', { body: {} })
    expect(open).toHaveBeenCalledWith('https://billing.stripe.com/p/session/test')
    service.dispose()
  })
  it('logout fences an in-flight checkout response and clears balance/source', async () => {
    let finish!: (value: unknown) => void
    const open = vi.fn()
    const service = new TokenBilling({ enabled: () => true, open, request: () => new Promise(resolve => { finish = resolve }) })
    const pending = service.checkout('extra')
    service.dispose()
    finish({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })
    expect((await pending).ok).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(service.snapshot()).toMatchObject({ source: 'monthly', balance: null, watching: false, checkout: 'idle' })
  })
  it('never calls billing or opens a browser without the explicit test gate', async () => {
    const request = vi.fn(), open = vi.fn()
    const service = new TokenBilling({ enabled: () => false, request, open })
    for (const result of await Promise.all([service.catalog(), service.refresh(), service.checkout('extra'), service.portal(), service.selectSource('prepaid')])) expect(result.ok).toBe(false)
    expect(request).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
  })
  it('repeated status reads cannot grant funds and each new purchase intent has a distinct key', async () => {
    const request = vi.fn<ConstructorParameters<typeof TokenBilling>[0]['request']>(async () => ({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' }))
    const service = new TokenBilling({ request, open: async () => {}, enabled: () => true })
    await service.checkout('extra')
    service.observeReturn()
    expect(service.snapshot().balance).toBeNull()
    expect(service.newPurchase().ok).toBe(true)
    await service.checkout('extra')
    expect(request.mock.calls[0][1]!.key).not.toBe(request.mock.calls[1][1]!.key)
    service.dispose()
  })
})

describe('S38-U2 durable retry intent', () => {
  it('isolates persisted retry intents by account and API, and fails closed on unreadable storage', () => {
    const directory = mkdtempSync(join(tmpdir(), 'u2-intents-'))
    const encryption = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(value.split('').reverse().join('')),
      decryptString: (value: Buffer) => value.toString().split('').reverse().join('')
    }
    try {
      const store = new TokenIntentStore(directory, encryption)
      const intent = { sku: 'extra', key: 'purchase-key-12345678' }
      store.write('api-a:account-a', intent)
      expect(new TokenIntentStore(directory, encryption).read('api-a:account-a')).toEqual(intent)
      expect(store.read('api-b:account-a')).toBeNull()
      expect(store.read('api-a:account-b')).toBeNull()
      const path = join(directory, readdirSync(directory)[0])
      expect(readFileSync(path, 'utf8')).not.toContain(intent.key)
      expect(() => new TokenIntentStore(directory, { ...encryption, isEncryptionAvailable: () => false }).read('api-a:account-a')).toThrow()
      writeFileSync(path, 'corrupt')
      expect(() => store.read('api-a:account-a')).toThrow()
      expect(readFileSync(path, 'utf8')).toBe('corrupt')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('watches for authoritative balance even after checkout response loss, with at most eight refreshes', async () => {
    vi.useFakeTimers()
    try {
      const request = vi.fn(async (path: string) => {
        if (path.endsWith('checkout')) throw new Error('response_lost')
        return balance()
      })
      const service = new TokenBilling({ request, open: async () => {}, enabled: () => true })
      await service.checkout('extra')
      expect(service.snapshot().watching).toBe(true)
      await vi.advanceTimersByTimeAsync(600000)
      expect(request.mock.calls.filter(([path]) => path.endsWith('balance'))).toHaveLength(8)
      expect(service.snapshot()).toMatchObject({ watching: false, checkout: 'unknown' })
      service.dispose()
    } finally { vi.useRealTimers() }
  })
  it('a server-confirmed expired checkout releases the retry intent, without declaring payment success', async () => {
    const request = vi.fn().mockRejectedValueOnce(new BillingRequestError('checkout_expired'))
      .mockResolvedValue({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })
    const writeIntent = vi.fn()
    const service = new TokenBilling({ request, writeIntent, open: async () => {}, enabled: () => true })
    expect(await service.checkout('extra')).toEqual({ ok: false, code: 'checkout_expired' })
    expect(service.snapshot()).toMatchObject({ checkout: 'idle', balance: null })
    expect(writeIntent).toHaveBeenLastCalledWith(null)
    await service.checkout('extra')
    expect(request.mock.calls[0][1].key).not.toBe(request.mock.calls[1][1].key)
    service.dispose()
  })
  it('a delayed portal open cannot restart polling after logout', async () => {
    let finish!: () => void
    const service = new TokenBilling({ enabled: () => true,
      request: async () => ({ url: 'https://billing.stripe.com/p/test' }),
      open: () => new Promise<void>(resolve => { finish = resolve }) })
    const pending = service.portal()
    await Promise.resolve()
    service.dispose()
    finish()
    expect(await pending).toEqual({ ok: false, code: 'stale_token' })
    expect(service.snapshot().watching).toBe(false)
    service.dispose()
  })
  it('reuses an unresolved request key after restart without persisting or publishing Stripe URLs', async () => {
    let stored: { sku: string; key: string } | null = null
    const readIntent = () => stored
    const writeIntent = (intent: typeof stored) => { stored = intent }
    const request = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })
    const deps = { enabled: () => true, open: async () => {}, request, readIntent, writeIntent }
    const first = new TokenBilling(deps)
    await first.checkout('extra'); first.dispose()
    const second = new TokenBilling(deps)
    second.restorePendingIntent()
    expect(second.snapshot()).toMatchObject({ checkout: 'unknown', pendingSku: 'extra', source: 'monthly' })
    await second.checkout('extra')
    expect(request.mock.calls[0][1].key).toBe(request.mock.calls[1][1].key)
    expect(JSON.stringify(stored)).not.toMatch(/https|cs_test/)
    expect(JSON.stringify(second.snapshot())).not.toMatch(/https|cs_test/)
    second.dispose()
  })
  it('fails before the payment request if the retry intent cannot be written durably', async () => {
    const request = vi.fn(), open = vi.fn()
    const service = new TokenBilling({ request, open, enabled: () => true, writeIntent() { throw new Error('disk_full') } })
    expect((await service.checkout('extra')).ok).toBe(false)
    expect(request).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled()
  })
})


describe('S39-U3b relay facts survive late billing surface mount', () => {
  it('keeps quota reason across refresh/source selection, clears it only on a new start or logout', async () => {
    const changed = vi.fn()
    const service = new TokenBilling({ request: async () => balance(), open: async () => {}, enabled: () => true, onChange: changed })
    service.onRelayUiEvent({ type: 'quota_exhausted', reason: 'monthly_uses_exhausted', billingSource: 'monthly' })
    await service.refresh()
    expect(service.snapshot().relayStop).toEqual({ reason: 'monthly_uses_exhausted', source: 'monthly' })
    expect(service.snapshot().source).toBe('monthly')
    await service.selectSource('prepaid')
    expect(service.snapshot().relayStop?.reason).toBe('monthly_uses_exhausted')
    service.onRelayUiEvent({ type: 'runway_snapshot', runway: { billingProfile: 'dedicated_input_audio_v1', billingSource: 'prepaid',
      rateVersion: 'v1', meterUnit: 'audio_ms', inputWindowSeconds: 30, refillAtRemainingSeconds: 25, maxTransferRealtimeMultiplier: 4 } })
    expect(service.snapshot().relayStop).toBeUndefined()
    expect(service.snapshot().runway?.billingSource).toBe('prepaid')
    service.onRelayUiEvent({ type: 'runway_unavailable' })
    expect(service.snapshot().runway).toBeUndefined()
    service.onRelayUiEvent({ type: 'quota_exhausted', reason: 'payment_issue', billingSource: 'monthly' })
    service.dispose()
    expect(service.snapshot().relayStop).toBeUndefined()
    expect(service.snapshot().source).toBe('monthly')
    expect(changed).toHaveBeenCalled()
  })
})
