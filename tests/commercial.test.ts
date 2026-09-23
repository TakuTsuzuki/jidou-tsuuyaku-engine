import { stagingAuthorityFixture } from './helpers/stagingAuthorityFixture'
import { billingBalanceFixture } from './helpers/tokenBillingFixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

const electronMock = vi.hoisted(() => ({
  opened: [] as string[],
  userDataDir: '/dev/null/jido-test',
  encryptionAvailable: false,
  openExternal: vi.fn<(url: string) => Promise<void>>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir, setAsDefaultProtocolClient: () => true },
  safeStorage: {
    isEncryptionAvailable: () => electronMock.encryptionAvailable,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString('utf8')
  },
  shell: {
    openExternal: (url: string) => electronMock.openExternal(url)
  }
}))

import {
  ERROR_COPY_MAP,
  getCommercialErrorCopy,
  V1_COMMERCIAL_ERROR_CODES
} from '../src/renderer/src/commercial/errorCopy'
import {
  boostEntryFromCommercialError,
  boostEntryFromConsents
} from '../src/main/commercial/boostAdmission'
import {
  CommercialController,
  createPkceAttempt,
  validatePkceCallback,
  validateCheckoutUrl,
  validateDocumentUrl
} from '../src/main/commercial/auth'
import { COMMERCIAL_AUTH_PROVIDER, commercialCallbackUrl } from '../src/main/commercial/config'
import type { CommercialAuthState } from '../src/main/commercial/types'
import { IPC } from '@shared/ipc'
import { PurchaseDeviceSecretStore } from '../src/main/commercial/billing/deviceSecretStore'

describe('S38 / T98 Commercial UI security boundary', () => {
  it('E-h: checkout URL はStripe hostの厳密一致だけを許可する', () => {
    const allowed = ['checkout.stripe.com']
    expect(validateCheckoutUrl('https://checkout.stripe.com/c/pay/example', allowed)).toBe(true)

    for (const malicious of [
      'https://checkout.stripe.com.attacker.invalid/c/pay/example',
      'https://checkout.stripe.com@attacker.invalid/c/pay/example',
      'https://checkout.stripe.com:444/c/pay/example',
      'http://checkout.stripe.com/c/pay/example',
      'javascript:alert(1)',
      'https://attacker.invalid/checkout.stripe.com'
    ]) {
      expect(validateCheckoutUrl(malicious, allowed), malicious).toBe(false)
    }
  })

  // T101b: 同意文面は「読んでから同意する」もの。URLはserver由来なので、
  // checkout URLと同じ厳密さで検証してからrendererへ渡す(E-h/CORE-0)。
  it('E-h: 同意文面URLはAPIと同一originのhttpsだけを通す', () => {
    const api = 'https://relay.example.test'
    expect(validateDocumentUrl(`${api}/legal/beta_terms`, api)).toBe(`${api}/legal/beta_terms`)

    for (const malicious of [
      'https://relay.example.test.attacker.invalid/legal/beta_terms',
      'https://relay.example.test@attacker.invalid/legal/beta_terms',
      'https://relay.example.test:444/legal/beta_terms',
      'http://relay.example.test/legal/beta_terms',
      'javascript:alert(1)',
      'file:///etc/passwd',
      ''
    ]) {
      expect(validateDocumentUrl(malicious, api), malicious).toBe('')
    }
    expect(validateDocumentUrl(`${api}/legal/beta_terms`, undefined)).toBe('')
    expect(validateDocumentUrl(42, api)).toBe('')
  })

  it('sensitive-useはordinary Terms 1件だけで開示し、追加ack kindを持たない', () => {
    const ui = readFileSync(resolve(__dirname, '../src/renderer/src/commercial/account.tsx'), 'utf8')
    expect(ui).toContain('利用規約に同意する')
    expect(ui).not.toContain('cross_border_transfer')
    expect(ui).not.toContain('usage_declaration')
    expect(ui).not.toContain('beta_terms')
    expect(ui).toContain('用途や内容を検査せず')
    // 文面を開けないときは同意させない。
    expect(ui).toContain("consent.documentUrl === ''")
  })

  it('S38-1 Supabase(GoTrue)の実callbackはclient stateを返さない。codeだけの形を受け付け、異なるstateとcodeなしは拒否する', () => {
    // GoTrue strips `state` from /authorize (reserved OAuth param) and redirects to `redirect_to?code=...` only
    // (supabase/auth internal/api/external.go + verify.go prepPKCERedirectURL). The code is bound to this attempt's
    // code_challenge, so the token exchange fails for any code not issued to this verifier (RFC 9700 §4.7.1).
    const attempt = createPkceAttempt(() => 'known-state', () => 'known-verifier')
    expect(validatePkceCallback('jidotsuyaku://auth/callback?code=code-1', attempt)).toEqual({ ok: true, code: 'code-1' })
    expect(validatePkceCallback('jidotsuyaku://auth/callback?code=code-1&state=', attempt))
      .toEqual({ ok: false, reason: 'state_mismatch' })
    expect(validatePkceCallback('jidotsuyaku://auth/callback?state=known-state', attempt))
      .toEqual({ ok: false, reason: 'invalid_callback' })
    expect(validatePkceCallback('jidotsuyaku://auth/callback?error=access_denied', attempt))
      .toEqual({ ok: false, reason: 'invalid_callback' })
    expect(validatePkceCallback('jidotsuyaku://evil/callback?code=code-1', attempt))
      .toEqual({ ok: false, reason: 'invalid_callback' })
  })

  it('PKCE callback はstate不一致を拒否する', () => {
    const attempt = createPkceAttempt(() => 'known-state', () => 'known-verifier')
    expect(
      validatePkceCallback('jidotsuyaku://auth/callback?code=code-1&state=other-state', attempt)
    ).toEqual({ ok: false, reason: 'state_mismatch' })
    expect(
      validatePkceCallback('jidotsuyaku://auth/callback?code=code-1&state=known-state', attempt)
    ).toEqual({ ok: true, code: 'code-1' })
  })

  it('renderer公開の認証stateにはtoken文字列を構造的に持たない', () => {
    const state: CommercialAuthState = {
      signedIn: true,
      profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null, featureEntitlements: [] }
    }
    const serialized = JSON.stringify(state)
    expect(serialized).not.toMatch(/access[_-]?token|refresh[_-]?token|secret-token/i)
    expect(Object.values(IPC.R2M)).toContain('commercial:auth:get')
    expect(Object.values(IPC.R2M)).not.toContain('commercial:token:get')
    const preload = readFileSync(resolve(__dirname, '../src/preload/index.ts'), 'utf8')
    expect(preload).not.toMatch(/access[_-]?token|refresh[_-]?token/i)
  })

  it('purchase device secretはatomic durableに作成し、既存cipher破損/safeStorage不可は再生成せずfail-closeする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-device-secret-'))
    const path = join(dir, 'device.bin')
    const storage = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(`cipher:${value}`),
      decryptString: (value: Buffer) => {
        const raw = value.toString()
        if (!raw.startsWith('cipher:')) throw new Error('corrupt')
        return raw.slice('cipher:'.length)
      }
    }
    try {
      const created = new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 7)).readOrCreate()
      expect(created).toEqual(Buffer.alloc(32, 7))
      expect(readdirSync(dir)).toEqual(['device.bin'])
      expect(new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 8)).readOrCreate()).toEqual(created)

      writeFileSync(path, 'truncated')
      expect(new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 9)).readOrCreate()).toBeNull()
      expect(readFileSync(path, 'utf8')).toBe('truncated')
      expect(new PurchaseDeviceSecretStore(path, { ...storage, isEncryptionAvailable: () => false }).readOrCreate()).toBeNull()
      expect(readFileSync(path, 'utf8')).toBe('truncated')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('S38-1 authorize URL', () => {
    const savedEnv = { ...process.env }
    let authorityDir = ''
    let rootAuthorityPath = ''
    let serverAuthorityPath = ''
    const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
    const writeAuthority = (path: string, value: unknown): string => {
      const bytes = JSON.stringify(value)
      writeFileSync(path, bytes)
      return sha(bytes)
    }

    beforeEach(() => {
      electronMock.opened.length = 0
      electronMock.openExternal.mockReset().mockImplementation(async (url: string) => {
        electronMock.opened.push(url)
      })
      electronMock.encryptionAvailable = true
      authorityDir = mkdtempSync(join(tmpdir(), 'commercial-authority-'))
      electronMock.userDataDir = authorityDir
      rootAuthorityPath = join(authorityDir, 'root.json')
      serverAuthorityPath = join(authorityDir, 'server.json')
      const common = {
        releaseTargetId: 'commercial-live-initial', endpointClass: 'live',
        apiOrigin: 'https://api.example.invalid', supabaseOrigin: 'https://abcdefghijklmnopqrst.supabase.co',
        credentialIssuerId: 'issuer-fixture', stripeAccountRef: 'account-fixture',
        providerCredentialRef: 'provider-ref', operatorCredentialRef: 'operator-ref',
        stripeCredentialRef: 'stripe-ref'
      }
      process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH = rootAuthorityPath
      process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256 = writeAuthority(rootAuthorityPath, {
        status: 'configured',
        commercialLive: { ...common, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live' }
      })
      process.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY = 'anon-key'
      process.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN = 'billing_pk_test_' + Buffer.from(JSON.stringify({ version: 1, mode: 'test', appId: 'jido', authUrl: common.supabaseOrigin, apiUrl: common.supabaseOrigin + '/functions/v1/billing', authKey: 'public' })).toString('base64url')
      process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH = serverAuthorityPath
      process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256 = writeAuthority(serverAuthorityPath, {
        schemaVersion: '1.0.0', ...common,
        supabaseAnonKeySha256: sha('anon-key')
      })
    })

    afterEach(() => {
      vi.restoreAllMocks()
      rmSync(authorityDir, { recursive: true, force: true })
      electronMock.encryptionAvailable = false
      electronMock.userDataDir = '/dev/null/jido-test'
      process.env = { ...savedEnv }
    })

    it('S37-U5 staging PKCE → balance → checkout/portal keeps legacy API unavailable and auth enforced', async () => {
      const fixture = stagingAuthorityFixture()
      const fixed = fixture.fixed()
      Object.assign(process.env, fixed.env, {
        JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootAuthorityPath,
        JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverAuthorityPath
      })
      writeFileSync(rootAuthorityPath, fixed.read(fixed.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH))
      writeFileSync(serverAuthorityPath, fixed.read(fixed.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH))
      const requests: string[] = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input); requests.push(url)
        if (url.includes('/auth/v1/token?')) return Response.json({ access_token: 'staging-jwt', refresh_token: 'staging-refresh' })
        if (url.endsWith('/functions/v1/billing/v1/balance')) return Response.json(billingBalanceFixture())
        if (url.endsWith('/functions/v1/billing/v1/checkout')) return Response.json({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/cs_test' })
        if (url.endsWith('/functions/v1/billing/v1/portal')) return Response.json({ url: 'https://billing.stripe.com/p/session/test' })
        throw new Error('Unexpected legacy/network call')
      })
      const controller = new CommercialController({ credentialReader: async () => null })
      await controller.hydrateCredential()
      expect(controller.authState()).toMatchObject({ environment: 'staging', signedIn: false })
      expect(await controller.refreshAccount()).toMatchObject({ ok: false, code: 'stale_token' })
      expect(await controller.consents()).toMatchObject({ ok: false, code: 'stale_token' })
      expect((await controller.beginLogin()).ok).toBe(true)
      const state = new URL(electronMock.opened[0]).searchParams.get('state')
      expect(await controller.handleDeepLink(`jidotsuyaku://auth/callback?code=staging-code&state=${state}`)).toEqual({ ok: true, value: undefined })
      expect(controller.authState()).toMatchObject({ environment: 'staging', signedIn: true, profile: null })
      expect(await controller.consents()).toEqual({ ok: true, value: [] })
      expect((await controller.quota()).ok).toBe(true)
      expect(await controller.billingRequest('/v1/checkout', { body: { sku: 'test' }, key: 'test-key' })).toHaveProperty('id', 'cs_test')
      expect(await controller.billingRequest('/v1/portal', { body: {} })).toHaveProperty('url')
      expect(await controller.recordAppBootMeasurement()).toBe(false)
      expect(await controller.acquireLlmUsageToken()).toEqual({ ok: false, code: 'server_unavailable' })
      expect(await controller.requestAccountExport()).toEqual({ ok: false, code: 'server_unavailable' })
      expect(requests).toHaveLength(4)
      expect(await controller.relayAccessToken()).toBe('staging-jwt')
      controller.sealAdmission()
      expect(await controller.consents()).toMatchObject({ ok: false, code: 'stale_token' })
      expect(await controller.refreshAccount()).toMatchObject({ ok: false, code: 'stale_token' })
      expect(await controller.relayAccessToken()).toBeNull()
    })

    it('owner裁定のprovider(Google)をconfig定数から付与する', async () => {
      expect(COMMERCIAL_AUTH_PROVIDER).toBe('google')
      const result = await new CommercialController().beginLogin()
      expect(result).toEqual({ ok: true, value: undefined })
      expect(electronMock.opened).toHaveLength(1)
      const url = new URL(electronMock.opened[0])
      expect(url.origin + url.pathname).toBe('https://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize')
      expect(url.searchParams.get('provider')).toBe(COMMERCIAL_AUTH_PROVIDER)
    })

    it('canonical commercial-100 identityをdependency live authorityからdowngradeせず保持する', async () => {
      const { resolveCommercialRuntimeConfig } = await import('../src/main/commercial/config')
      const config = resolveCommercialRuntimeConfig(process.env)
      expect(config).toMatchObject({
        releaseTargetId: 'commercial-100',
        dependencyReleaseTargetId: 'commercial-live-initial',
        contractId: 'Commercial100',
        environmentAuthorityPointer: 'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100'
      })
      expect(config?.releaseTargetId).not.toBe(config?.dependencyReleaseTargetId)
      expect(config?.releaseTargetId).not.toBe('initial')
    })

    it('PKCEパラメータは従来どおり全て付く(回帰防止)', async () => {
      const result = await new CommercialController().beginLogin()
      expect(result.ok).toBe(true)
      const params = new URL(electronMock.opened[0]).searchParams
      expect(params.get('response_type')).toBe('code')
      expect(params.get('redirect_to')).toBe(commercialCallbackUrl())
      expect(params.get('code_challenge_method')).toBe('S256')
      expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect((params.get('state') ?? '').length).toBeGreaterThan(0)
      expect(params.get('code_challenge')).not.toBe(params.get('state'))
    })

    it('同時login要求はsingle-flightでexact authorize URLを1回だけ開く', async () => {
      let release!: () => void
      electronMock.openExternal.mockImplementation(async (url: string) => {
        electronMock.opened.push(url)
        await new Promise<void>((resolve) => { release = resolve })
      })
      const controller = new CommercialController()
      const first = controller.beginLogin()
      const second = controller.beginLogin()
      expect(electronMock.opened).toHaveLength(1)
      release()
      await expect(Promise.all([first, second])).resolves.toEqual([
        { ok: true, value: undefined },
        { ok: true, value: undefined }
      ])
      expect(electronMock.openExternal).toHaveBeenCalledTimes(1)
      const opened = new URL(electronMock.opened[0])
      expect(opened.origin + opened.pathname).toBe('https://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize')
      expect(opened.searchParams.get('provider')).toBe('google')
      expect(opened.searchParams.get('redirect_to')).toBe(commercialCallbackUrl())
    })

    it('openExternal失敗はtyped failureで終端し、次のloginを再試行できる', async () => {
      electronMock.openExternal
        .mockRejectedValueOnce(new Error('browser unavailable'))
        .mockImplementationOnce(async (url: string) => { electronMock.opened.push(url) })
      const controller = new CommercialController()
      await expect(controller.beginLogin()).resolves.toEqual({ ok: false, code: 'server_unavailable' })
      await expect(controller.beginLogin()).resolves.toEqual({ ok: true, value: undefined })
      expect(electronMock.openExternal).toHaveBeenCalledTimes(2)
      expect(electronMock.opened).toHaveLength(1)
    })

    it('cross-pair authority bytesはclient構築前に拒否しfetch/shell effect 0', async () => {
      process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256 = writeAuthority(serverAuthorityPath, {
        schemaVersion: '1.0.0', releaseTargetId: 'commercial-live-initial', endpointClass: 'sandbox',
        apiOrigin: 'https://api.example.invalid', supabaseOrigin: 'https://abcdefghijklmnopqrst.supabase.co',
        credentialIssuerId: 'issuer-fixture', stripeAccountRef: 'account-fixture',
        providerCredentialRef: 'provider-ref', operatorCredentialRef: 'operator-ref', stripeCredentialRef: 'stripe-ref',
        supabaseAnonKeySha256: sha('anon-key')
      })
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      const result = await new CommercialController().beginLogin()
      expect(result).toEqual({ ok: false, code: 'server_unavailable' })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(electronMock.opened).toEqual([])
      fetchSpy.mockRestore()
    })

    it.each([
      {
        label: 'env全欠落かつpackaged resource欠落',
        mutate: () => {
          for (const key of [
            'JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH',
            'JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256',
            'JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH',
            'JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256',
            'JIDO_COMMERCIAL_SUPABASE_ANON_KEY'
          ]) delete process.env[key]
        }
      },
      {
        label: 'partial env override',
        mutate: () => { delete process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256 }
      },
      {
        label: 'publishable key hash drift',
        mutate: () => { process.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY = 'wrong-key' }
      }
    ])('$label はloginのshell/fetch effect 0へ閉じる', async ({ mutate }) => {
      mutate()
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      await expect(new CommercialController().beginLogin()).resolves.toEqual({
        ok: false, code: 'server_unavailable'
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(electronMock.opened).toEqual([])
    })

    it('root canonical dependency profile labelだけを受理し旧live labelはshell/fetch effect 0', async () => {
      const canonical = JSON.parse(readFileSync(rootAuthorityPath, 'utf8')) as { commercialLive: Record<string, unknown> }
      canonical.commercialLive.dependencyProfileSemanticLabel = 'commercial-live-initial'
      process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256 = writeAuthority(rootAuthorityPath, canonical)
      const fetchSpy = vi.spyOn(globalThis, 'fetch')
      await expect(new CommercialController().beginLogin()).resolves.toEqual({ ok: false, code: 'server_unavailable' })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(electronMock.opened).toEqual([])
    })

    describe('authenticated commercial runtime contracts', () => {
      const installAuthBytes = () => {
        writeFileSync(join(authorityDir, 'commercial-auth.bin'), JSON.stringify({
          access_token: 'access-fixture', refresh_token: 'refresh-fixture'
        }))
      }
      const authenticatedController = async (): Promise<CommercialController> => {
        const controller = new CommercialController({
          credentialReader: async () => ({
            access_token: 'access-fixture', refresh_token: 'refresh-fixture'
          })
        })
        await controller.hydrateCredential()
        return controller
      }

      it('43文字未満をmainで拒否し、fetch effect 0にする', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
        await expect(new CommercialController().redeemAdmission('too-short')).resolves.toEqual({
          ok: false, code: 'admission_token_invalid'
        })
        expect(fetchSpy).not.toHaveBeenCalled()
      })

      it('実エントリポイントへraw tokenを1回だけ送りtyped receiptを返す', async () => {
        installAuthBytes()
        const token = 't'.repeat(43)
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
          admitted: true, idempotent: false
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
        await expect((await authenticatedController()).redeemAdmission(token)).resolves.toEqual({
          ok: true, value: { admitted: true, idempotent: false }
        })
        expect(fetchSpy).toHaveBeenCalledTimes(1)
        expect(fetchSpy).toHaveBeenCalledWith('https://api.example.invalid/api/admission/redeem', expect.objectContaining({
          method: 'POST', body: JSON.stringify({ campaign_token: token })
        }))
      })

      it.each([
        'admission_token_invalid',
        'admission_campaign_inactive',
        'admission_capacity_reached'
      ] as const)('server public code %sをprovider detailなしで保存する', async (code) => {
        installAuthBytes()
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ code }), {
          status: 403, headers: { 'content-type': 'application/json' }
        }))
        await expect((await authenticatedController()).redeemAdmission('t'.repeat(43))).resolves.toEqual({
          ok: false, code
        })
      })

      it('malformed successはtyped successにせずfail-closedにする', async () => {
        installAuthBytes()
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ admitted: true }), {
          status: 200, headers: { 'content-type': 'application/json' }
        }))
        await expect((await authenticatedController()).redeemAdmission('t'.repeat(43))).resolves.toEqual({
          ok: false, code: 'server_unavailable'
        })
      })

      it.each([Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1000', null])(
        'S38-U2 monthly micro %s is rejected without numeric coercion', async (invalid) => {
          installAuthBytes()
          const base = billingBalanceFixture()
          vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
            ...base, monthly: { ...base.monthly, tokens_used_micro: invalid }
          })))
          await expect((await authenticatedController()).quota()).resolves.toEqual({ ok: false, code: 'server_unavailable' })
        }
      )

      it('support create/statusはserver exact contractをconsumeしstatus tokenをrendererへ返さない', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(new Response(JSON.stringify({
            ticket_id: '00000000-0000-4000-8000-000000000001',
            status_token: '00000000-0000-4000-8000-000000000002', state: 'open', intake: '24x7-bot',
            human_hours: 'Japan business weekdays 10:00-18:00 JST',
            critical_initial_response_objective: 'PT24H', bot_authority: []
          }), { status: 202, headers: { 'content-type': 'application/json' } }))
          .mockResolvedValueOnce(new Response(JSON.stringify({
            ticket_id: '00000000-0000-4000-8000-000000000001', state: 'open', severity: 'critical',
            created_at: '2026-08-29T00:00:00Z', human_initial_response_due_at: '2026-08-30T00:00:00Z',
            human_hours: 'Japan business weekdays 10:00-18:00 JST'
          }), { status: 200, headers: { 'content-type': 'application/json' } }))
        const controller = await authenticatedController()
        const created = await controller.createSupportTicket({ contact: 'person@example.test', severity: 'critical', summary: 'help' })
        expect(created).toEqual({ ok: true, value: expect.objectContaining({ ticketId: '00000000-0000-4000-8000-000000000001', botAuthority: [] }) })
        expect(JSON.stringify(created)).not.toContain('00000000-0000-4000-8000-000000000002')
        await expect(controller.supportTicketStatus('00000000-0000-4000-8000-000000000001'))
          .resolves.toEqual({ ok: true, value: expect.objectContaining({ state: 'open', severity: 'critical' }) })
        expect(String(fetchSpy.mock.calls[1][0])).toContain('token=00000000-0000-4000-8000-000000000002')
      })

      it('account deleteはfresh lifecycle authority→typed DELETEのexact 2 effectだけを許可する', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(new Response(JSON.stringify({ snapshot: { version: 'AccountDeleteRequestAuthority/v1' }, signature: 'signed' }), { status: 200 }))
          .mockResolvedValueOnce(new Response(JSON.stringify({
            request_id: '00000000-0000-4000-8000-000000000003', state: 'pending',
            cancel_until: '2026-09-05T00:00:00Z', purge_due_at: '2026-09-28T00:00:00Z',
            external_blocker: 'AUTH_IDENTITY_DELETE_RECEIPT_REQUIRED'
          }), { status: 202 }))
        const controller = await authenticatedController()
        await expect(controller.requestAccountDelete('delete-account')).resolves.toEqual({
          ok: true, value: expect.objectContaining({ state: 'pending', requestId: '00000000-0000-4000-8000-000000000003' })
        })
        expect(fetchSpy).toHaveBeenNthCalledWith(1, 'https://api.example.invalid/api/me/lifecycle-authority', expect.objectContaining({
          method: 'POST', body: JSON.stringify({ action: 'delete', confirmation: 'delete-account' })
        }))
        expect(fetchSpy).toHaveBeenNthCalledWith(2, 'https://api.example.invalid/api/me', expect.objectContaining({
          method: 'DELETE', body: JSON.stringify({ confirmation: 'delete-account', step_up_receipt: {
            snapshot: { version: 'AccountDeleteRequestAuthority/v1' }, signature: 'signed'
          } })
        }))
      })

      it('logout admission seal aborts pending POST and forbids all post-seal network effect', async () => {
        installAuthBytes()
        let observedSignal: AbortSignal | undefined
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
          observedSignal = init?.signal ?? undefined
          return await new Promise<Response>((_resolve, reject) => {
            observedSignal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
          })
        })
        const controller = await authenticatedController()
        const pending = controller.redeemAdmission('t'.repeat(43))
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledOnce())
        controller.sealAdmission()
        await expect(pending).resolves.toEqual({ ok: false, code: 'stale_token' })
        expect(observedSignal?.aborted).toBe(true)
        await expect(controller.relayAccessToken()).resolves.toBeNull()
        expect(controller.relayCleanupAccessToken()).toBe('access-fixture')
        await expect(controller.redeemAdmission('t'.repeat(43))).resolves.toEqual({ ok: false, code: 'stale_token' })
        expect(fetchSpy).toHaveBeenCalledOnce()
        controller.releaseAdmissionAfterLogout()
      })

      it('metered LLMはusage tokenで認可し、LLM入口の401は発行口で1回だけ再発行して再送する(S67-3)', async () => {
        installAuthBytes()
        const usageToken = (token: string) => new Response(JSON.stringify({
          token, token_type: 'Bearer', usage_scope: ['llm.tokens'],
          expires_at: new Date(Date.now() + 600_000).toISOString()
        }), { status: 200, headers: { 'content-type': 'application/json' } })
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(usageToken('cgt_first'))
          .mockResolvedValueOnce(new Response(JSON.stringify({
            error: { code: 'invalid_api_key', type: 'invalid_api_key', message: 'expired' }
          }), { status: 401, headers: { 'content-type': 'application/json' } }))
          .mockResolvedValueOnce(usageToken('cgt_second'))
          .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'chatcmpl-1' }), {
            status: 200, headers: { 'content-type': 'application/json' }
          }))
        const controller = await authenticatedController()

        const response = await controller.meteredLlmFetch(
          'https://api.example.invalid/llm/v1/chat/completions',
          {
            method: 'POST',
            headers: { 'Idempotency-Key': 'jido-test-preserve-on-refresh' },
            body: JSON.stringify({ model: 'demo' })
          }
        )

        expect(response.status).toBe(200)
        expect(fetchSpy).toHaveBeenCalledTimes(4)
        const calls = fetchSpy.mock.calls
        expect(calls[0]?.[0]).toBe('https://api.example.invalid/api/llm/usage-tokens')
        expect(new Headers(calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer access-fixture')
        expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual({ usage_scope: ['llm.tokens'] })
        expect(calls[1]?.[0]).toBe('https://api.example.invalid/llm/v1/chat/completions')
        expect(new Headers(calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer cgt_first')
        expect(calls[2]?.[0]).toBe('https://api.example.invalid/api/llm/usage-tokens')
        expect(calls[3]?.[0]).toBe('https://api.example.invalid/llm/v1/chat/completions')
        expect(new Headers(calls[3]?.[1]?.headers).get('authorization')).toBe('Bearer cgt_second')
        expect(new Headers(calls[3]?.[1]?.headers).get('idempotency-key')).toBe('jido-test-preserve-on-refresh')
        // The user JWT never reaches the LLM entry and an LLM 401 never triggers a Supabase refresh.
        expect(calls.every(([, init]) => new Headers(init?.headers).get('authorization') !== 'Bearer access-fixture' ||
          String(calls[0]?.[0]).endsWith('/api/llm/usage-tokens'))).toBe(true)
        expect(calls.some(([url]) => String(url).includes('/auth/v1/token'))).toBe(false)
      })

      it('usage token発行口が未提供(404)なら認可喪失にせずLLMだけ不可にする(S67-3)', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(
          JSON.stringify({ code: 'not_found' }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        ))
        const controller = await authenticatedController()

        await expect(controller.acquireLlmUsageToken()).resolves.toEqual({ ok: false, code: 'not_found' })
        expect(fetchSpy).toHaveBeenCalledTimes(1)
        await expect(controller.relayAccessToken()).resolves.toBe('access-fixture')
      })

      it('/api/me stale tokenは同じauthority-loss ownerをawaitし、tombstone前にsigned-outを公開しない', async () => {
        installAuthBytes()
        vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'stale_token' }), {
            status: 401, headers: { 'content-type': 'application/json' }
          }))
          .mockResolvedValueOnce(new Response('{}', {
            status: 401, headers: { 'content-type': 'application/json' }
          }))
        const controller = await authenticatedController()
        const observed: Array<{ signedIn: boolean; lifecycle: unknown }> = []
        const authorityLost = vi.fn(async () => {
          observed.push({
            signedIn: controller.authState().signedIn,
            lifecycle: controller.authState().accountLifecycle
          })
          controller.sealAdmission()
          observed.push({
            signedIn: controller.authState().signedIn,
            lifecycle: controller.authState().accountLifecycle
          })
          controller.logout()
          controller.releaseAdmissionAfterLogout()
        })
        controller.setAuthorityLostHandler(authorityLost)

        await expect(controller.refreshAccount()).resolves.toEqual({ ok: false, code: 'stale_token' })
        expect(authorityLost).toHaveBeenCalledOnce()
        expect(observed).toEqual([
          { signedIn: true, lifecycle: 'active' },
          { signedIn: true, lifecycle: 'revoking' }
        ])
        expect(controller.authState()).toMatchObject({
          signedIn: false,
          accountLifecycle: 'signed_out'
        })
      })

      it('古いauth generationの遅延stale応答は新しいloginを無効化しない', async () => {
        installAuthBytes()
        let releaseResponse!: (response: Response) => void
        vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => await new Promise<Response>((resolve) => {
          releaseResponse = resolve
        }))
        const controller = await authenticatedController()
        const authorityLost = vi.fn(async () => undefined)
        controller.setAuthorityLostHandler(authorityLost)
        const staleRefresh = controller.refreshAccount()
        await vi.waitFor(() => expect(releaseResponse).toBeTypeOf('function'))

        await controller.beginLogin()
        releaseResponse(new Response(JSON.stringify({ code: 'stale_token' }), {
          status: 401, headers: { 'content-type': 'application/json' }
        }))

        await expect(staleRefresh).resolves.toEqual({ ok: false, code: 'stale_token' })
        expect(authorityLost).not.toHaveBeenCalled()
        expect(controller.authState().signedIn).toBe(true)
      })

      it('S38-U2: held micro fields are mandatory and never coerced to zero', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
        const respond = (body: unknown) => fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(body)))
        const base = billingBalanceFixture()
        base.monthly.tokens_held_micro = 1250
        respond(base)
        const controller = await authenticatedController()
        const result = await controller.quota()
        expect(result.ok && result.value.monthly.tokens_held_micro).toBe(1250)
        expect(fetchSpy.mock.calls[0][0]).toBe('https://abcdefghijklmnopqrst.supabase.co/functions/v1/billing/v1/balance')
        for (const invalid of [undefined, -1, 1.5, '100', null, Number.MAX_SAFE_INTEGER + 1]) {
          respond({ ...base, monthly: { ...base.monthly, tokens_held_micro: invalid } })
          expect(await controller.quota()).toEqual({ ok: false, code: 'server_unavailable' })
        }
      })

      it('S38-U2: prepaid expiry is decoded by the actual authenticated consumer', async () => {
        installAuthBytes()
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(billingBalanceFixture())))
        const result = await (await authenticatedController()).quota()
        expect(result.ok && result.value.prepaid.grants).toEqual(billingBalanceFixture().prepaid.grants)
      })

      it('S38-U2: malformed/unsafe prepaid grant fields invalidate the entire balance', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
        for (const grant of [{ remaining_micro: -1, expires_at: '2026-10-01T00:00:00Z' },
          { remaining_micro: Number.MAX_SAFE_INTEGER + 1, expires_at: '2026-10-01T00:00:00Z' },
          { remaining_micro: 1, expires_at: 'tomorrow' }, { expires_at: '2026-10-01T00:00:00Z' }]) {
          const base = billingBalanceFixture()
          fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ ...base, prepaid: { ...base.prepaid, grants: [grant] } })))
          expect(await (await authenticatedController()).quota()).toEqual({ ok: false, code: 'server_unavailable' })
        }
      })

      it('S38-U2: checkout sends only sku and keeps the key across an Auth refresh', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
          .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }))
          .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh' })))
          .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/test' })))
        await (await authenticatedController()).billingRequest('/v1/checkout', { body: { sku: 'extra' }, key: 'same-key-123456789' })
        const checkoutCalls = fetchSpy.mock.calls.filter(([url]) => String(url).endsWith('/v1/checkout'))
        expect(checkoutCalls).toHaveLength(2)
        for (const [, init] of checkoutCalls) {
          expect(init?.body).toBe(JSON.stringify({ sku: 'extra' }))
          expect(init?.headers).toMatchObject({ 'Idempotency-Key': 'same-key-123456789' })
          expect(init?.redirect).toBe('error')
        }
      })

      it('S38-U2: dedicated error codes stay bounded and repeated 401 loses authority', async () => {
        installAuthBytes()
        const controller = await authenticatedController()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
        for (const [status, error, expected] of [
          [409, 'checkout_expired', 'checkout_expired'],
          [409, 'subscription_already_exists', 'subscription_already_exists'],
          [409, 'subscription_checkout_pending', 'subscription_checkout_pending'],
          [404, 'customer_not_found', 'customer_not_found'],
          [503, 'service_unavailable', 'server_unavailable'],
          [400, 'private-server-detail', 'server_unavailable']
        ] as const) {
          fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error }), { status }))
          await expect(controller.billingRequest('/v1/portal', { body: {} })).rejects.toMatchObject({ code: expected })
        }
        const lost = vi.fn(async () => {})
        controller.setAuthorityLostHandler(lost)
        fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 401 }))
          .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh' })))
          .mockResolvedValueOnce(new Response('{}', { status: 401 }))
        await expect(controller.billingRequest('/v1/balance')).rejects.toMatchObject({ code: 'stale_token' })
        expect(lost).toHaveBeenCalledOnce()
      })

      it('initial-market app_bootは内容非保持の固定schemaで送り、失敗再試行は同じevent idを使う', async () => {
        installAuthBytes()
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
          .mockRejectedValueOnce(new Error('offline'))
          .mockResolvedValueOnce(new Response(JSON.stringify({
            accepted: true, idempotent: false, event_id: '00000000-0000-4000-8000-000000000001'
          }), { status: 202, headers: { 'content-type': 'application/json' } }))
        const controller = await authenticatedController()
        await expect(controller.recordAppBootMeasurement()).resolves.toBe(false)
        await expect(controller.recordAppBootMeasurement()).resolves.toBe(true)
        const bodies = fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>)
        expect(bodies[0]?.event_id).toBe(bodies[1]?.event_id)
        expect(bodies[0]).toEqual({
          event_id: bodies[0]?.event_id,
          milestone: 'app_boot',
          occurred_at: expect.any(String)
        })
        expect(JSON.stringify(bodies)).not.toMatch(/audio|transcript|translation|body|payload|secret|token|credential|text/iu)
      })
    })
  })

  it('UX-SPEC §12 v1 error codes have fixed copy and exclude unsettled_arrears', () => {
    for (const code of V1_COMMERCIAL_ERROR_CODES) {
      expect(ERROR_COPY_MAP[code], code).toBeDefined()
    }
    expect(ERROR_COPY_MAP).not.toHaveProperty('unsettled_arrears')
    expect(getCommercialErrorCopy('server_unavailable').title).toBe('サーバに接続できません')
    expect(JSON.stringify(getCommercialErrorCopy('unexpected-provider-detail'))).not.toContain('unexpected-provider-detail')
  })

  it("Cloud admission maps consent, funding, authority and unknown to distinct states", () => {
    expect(boostEntryFromConsents([{
      kind: 'terms', docVersion: 'v2', docHash: 'sha256:example', documentUrl: 'https://example.test/terms', acceptedAt: null
    }])).toEqual({ kind: 'action_required', action: 'accept_consent' })
    expect(boostEntryFromCommercialError('consent_required')).toEqual({
      kind: 'action_required', action: 'accept_consent'
    })
    expect(boostEntryFromCommercialError('insufficient_balance')).toEqual({
      kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans'
    })
    expect(boostEntryFromCommercialError('stale_token')).toEqual({
      kind: 'action_required', action: 'login'
    })
    // 402 supplier_paused (server a87ffea4, v2-draft): never a purchase action for the customer.
    expect(boostEntryFromCommercialError('supplier_paused')).toEqual({
      kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded'
    })
    expect(getCommercialErrorCopy('supplier_paused').action).not.toMatch(/追加|購入|チケット/u)
    expect(boostEntryFromCommercialError('server_unavailable')).toEqual({
      kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded'
    })
  })
})
