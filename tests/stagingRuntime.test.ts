import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stagingAuthorityFixture, stagingOrigin, stagingRelay } from './helpers/stagingAuthorityFixture'
import { billingBalanceFixture } from './helpers/tokenBillingFixture'
import { dedicatedResponse, attempt } from './helpers/relayDedicatedFixture'

const harness = vi.hoisted(() => ({ directory: '', opened: [] as string[],
  readCredential: vi.fn(async (): Promise<{ access_token: string; refresh_token: string } | null> => null),
  handlers: new Map<string, (...args: any[]) => any>(), clients: [] as any[] }))
vi.mock('electron', () => ({ app: { getPath: () => harness.directory, setAsDefaultProtocolClient: () => true, on() {}, once() {} },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v), decryptString: (v: Buffer) => v.toString() },
  shell: { openExternal: async (url: string) => { harness.opened.push(url) } } }))
vi.mock('../src/main/commercial/credentialReader', () => ({ commercialCredentialReader: harness.readCredential }))
vi.mock('../src/main/ipcTrust', async importOriginal => ({ ...await importOriginal<object>(),
  trustedIpcMain: { handle: (name: string, fn: (...args: any[]) => any) => harness.handlers.set(name, fn) } }))
// HTTP, authority, Auth, admission and billing are real; only the WS transport is effect-zero.
vi.mock('../src/main/commercial/relay/client', () => ({ RelayClient: class {
  constructor(private options: any) { harness.clients.push(options) }
  async start() { this.options.onReady() }
  stop() {}
  sendAudio() {}
  flush() {}
} }))
import { createCommercialEdition, COMMERCIAL_LIVE_SALE_ALLOWED } from '../src/main/commercial/edition'
import { IPC } from '../src/shared/ipc'
import { BoostReconciler, type BoostPorts } from '../src/main/boost/reconciler'
import { IDLE_LOCAL_LANES } from '../src/shared/processingState'
const savedEnv = { ...process.env }
afterEach(() => {
  vi.restoreAllMocks()
  harness.readCredential.mockReset().mockResolvedValue(null)
  // Each test reads its own first opened URL / relay client.
  harness.opened.length = 0
  harness.clients.length = 0
  process.env = { ...savedEnv }
  rmSync(harness.directory, { recursive: true, force: true })
})

describe('S37-U5 staging edition journey (no external effects)', () => {
  it('S55/S66-4 U6 settles before hydration, then refreshes the real Commercial entry to ready', async () => {
    harness.directory = mkdtempSync(join(tmpdir(), 'u6-runtime-'))
    const fixed = stagingAuthorityFixture().fixed()
    Object.assign(process.env, fixed.env, {
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: join(harness.directory, 'root.json'),
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: join(harness.directory, 'server.json')
    })
    writeFileSync(process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH))
    writeFileSync(process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH))
    let finishHydration!: (tokens: { access_token: string; refresh_token: string }) => void
    harness.readCredential.mockImplementationOnce(() => new Promise(resolve => { finishHydration = resolve }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      expect(String(input)).toBe(stagingOrigin + '/functions/v1/billing/v1/balance')
      return Response.json(billingBalanceFixture())
    })
    const runtime = createCommercialEdition({ currentLanguageCloudAttempt: attempt })
    expect(await runtime.resolveBoostEntry!()).toEqual({ kind: 'unavailable', reason: 'verification_failed', retry: 'bounded' })
    expect(harness.readCredential).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    const ports: BoostPorts = {
      resolveEntry: () => runtime.resolveBoostEntry!(), applyProvider: async () => 'local',
      startSession: async () => ({ kind: 'absent' }), stopSession: async () => {}, runCleanup: async () => {},
      lanes: () => IDLE_LOCAL_LANES, providerMode: () => 'local', speakIdle: () => true, publish: () => {}
    }
    const machine = new BoostReconciler(ports, { laneReadiness: () => ({ stt: false, minutes: false }) })
    machine.start()
    await machine.settled()
    expect(machine.currentFacts().entry.kind).toBe('unavailable')
    // Simulate the already-visible window admitting credential work (production wiring is covered by S55).
    const hydration = runtime.hydrateCredential!()
    expect(await runtime.resolveBoostEntry!()).toMatchObject({ kind: 'unavailable' })
    finishHydration({ access_token: 'header.' + Buffer.from(JSON.stringify({ sub: 'u6-account' })).toString('base64url') + '.signature', refresh_token: 'u6-refresh' })
    await hydration
    machine.refreshEntry('automatic')
    await machine.settled()
    expect(machine.currentFacts().entry.kind).toBe('ready')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('S37-A1/S38-1 signs in from the real GoTrue callback shape (no state) and projects a rejected callback to the account entry', async () => {
    harness.directory = mkdtempSync(join(tmpdir(), 'a1-runtime-'))
    const fixture = stagingAuthorityFixture(), fixed = fixture.fixed()
    Object.assign(process.env, fixed.env, {
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: join(harness.directory, 'root.json'),
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: join(harness.directory, 'server.json')
    })
    writeFileSync(process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH))
    writeFileSync(process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH))
    const jwt = 'header.' + Buffer.from(JSON.stringify({ sub: 'staging-account', email: 'aoi@example.com', user_metadata: { full_name: 'Aoi Tanaka', avatar_url: 'https://lh3.googleusercontent.com/a/x' } })).toString('base64url') + '.signature'
    const exchanges: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === stagingOrigin + '/auth/v1/token?grant_type=pkce') {
        exchanges.push(String(init?.body))
        return Response.json({ access_token: jwt, refresh_token: 'staging-refresh' })
      }
      if (url === stagingOrigin + '/functions/v1/billing/v1/balance') return Response.json(billingBalanceFixture())
      throw new Error('Unexpected request')
    })
    const runtime = createCommercialEdition({ currentLanguageCloudAttempt: attempt })
    const invoke = (name: string, ...args: unknown[]) => harness.handlers.get(name)!({}, ...args)
    runtime.install()
    await runtime.hydrateCredential?.()

    // A callback that fails validation is one-time and is shown to the entry instead of waiting forever.
    await invoke(IPC.R2M.COMMERCIAL_LOGIN)
    await runtime.handleDeepLink?.('jidotsuyaku://auth/callback?error=access_denied')
    expect(await invoke(IPC.R2M.COMMERCIAL_AUTH_GET)).toMatchObject({ ok: true, value: { signedIn: false, signInFailed: true } })
    expect(exchanges).toEqual([])

    // A new attempt clears the failure; GoTrue's `redirect_to?code=...` (no state) completes the PKCE exchange.
    await invoke(IPC.R2M.COMMERCIAL_LOGIN)
    expect((await invoke(IPC.R2M.COMMERCIAL_AUTH_GET) as { value: object }).value).not.toHaveProperty('signInFailed')
    await runtime.handleDeepLink?.('jidotsuyaku://auth/callback?code=gotrue-code')
    expect(exchanges).toHaveLength(1)
    expect(JSON.parse(exchanges[0])).toMatchObject({ auth_code: 'gotrue-code' })
    expect(JSON.parse(exchanges[0]).code_verifier).toEqual(expect.any(String))
    const signedIn = await invoke(IPC.R2M.COMMERCIAL_AUTH_GET) as { value: Record<string, unknown> }
    expect(signedIn.value).toMatchObject({ signedIn: true, identity: { displayName: 'Aoi Tanaka', email: 'aoi@example.com' } })
    expect(signedIn.value).not.toHaveProperty('signInFailed')
    expect(JSON.stringify(signedIn.value)).not.toMatch(/googleusercontent|staging-refresh|header\./u)

    // The consumed attempt rejects a replayed code without a second exchange.
    await runtime.handleDeepLink?.('jidotsuyaku://auth/callback?code=gotrue-code')
    expect(exchanges).toHaveLength(1)
  })

  it('logs in, buys only in test, enters Boost without old consents, starts dedicated simul and logs out', async () => {
    harness.directory = mkdtempSync(join(tmpdir(), 'u5-runtime-'))
    const fixture = stagingAuthorityFixture(), fixed = fixture.fixed()
    Object.assign(process.env, fixed.env, {
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: join(harness.directory, 'root.json'),
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: join(harness.directory, 'server.json')
    })
    writeFileSync(process.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH))
    writeFileSync(process.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH!, fixed.read(fixed.env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH))
    const jwt = 'header.' + Buffer.from(JSON.stringify({ sub: 'staging-account' })).toString('base64url') + '.signature'
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input); requests.push(url)
      if (url === stagingOrigin + '/auth/v1/token?grant_type=pkce') return Response.json({ access_token: jwt, refresh_token: 'staging-refresh' })
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${jwt}`)
      if (url === stagingOrigin + '/functions/v1/billing/v1/balance') return Response.json(billingBalanceFixture())
      if (url === stagingOrigin + '/functions/v1/billing/v1/checkout') return Response.json({ id: 'cs_test', url: 'https://checkout.stripe.com/c/pay/cs_test' })
      if (url === stagingOrigin + '/functions/v1/billing/v1/portal') return Response.json({ url: 'https://billing.stripe.com/p/session/test' })
      if (url === stagingRelay + '/api/sessions' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toMatchObject({ mode: 'simul', billing_source: 'monthly' })
        return Response.json({ ...dedicatedResponse(), ws_url: stagingRelay.replace('https:', 'wss:') + '/ws/relay' })
      }
      if (url === stagingRelay + '/api/sessions/active') return Response.json(null)
      if (url.startsWith(stagingRelay + '/api/sessions/') && init?.method === 'DELETE') return new Response(null, { status: 204 })
      throw new Error('Unexpected old platform or external request')
    })
    const runtime = createCommercialEdition({ currentLanguageCloudAttempt: attempt })
    const invoke = (name: string, ...args: unknown[]) => harness.handlers.get(name)!({}, ...args)
    runtime.install()
    await runtime.hydrateCredential?.()
    expect(COMMERCIAL_LIVE_SALE_ALLOWED).toBe(false)
    expect(await runtime.resolveBoostEntry?.()).toMatchObject({ kind: 'action_required', action: 'login' })
    expect(await invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, 'test')).toMatchObject({ ok: false })
    await invoke(IPC.R2M.COMMERCIAL_LOGIN)
    const state = new URL(harness.opened[0]).searchParams.get('state')
    await runtime.handleDeepLink?.(`jidotsuyaku://auth/callback?code=staging-code&state=${state}`)
    await runtime.recoverPurchase?.()
    expect(await invoke(IPC.R2M.COMMERCIAL_AUTH_GET)).toMatchObject({ ok: true, value: { signedIn: true, environment: 'staging' } })
    expect(await invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, 'test')).toMatchObject({ ok: true })
    expect(await invoke(IPC.R2M.COMMERCIAL_BILLING_PORTAL)).toMatchObject({ ok: true })
    expect(await runtime.resolveBoostEntry?.()).toMatchObject({ kind: 'ready' })
    expect(COMMERCIAL_LIVE_SALE_ALLOWED).toBe(false)
    expect(await runtime.relay!.startMeeting('meeting-u3b', attempt())).toBe(true)
    expect(harness.clients[0]).toMatchObject({ apiUrl: stagingRelay })
    expect(await invoke(IPC.R2M.COMMERCIAL_LOGOUT)).toMatchObject({ ok: true })
    expect(await runtime.resolveBoostEntry?.()).toMatchObject({ kind: 'action_required', action: 'login' })
    expect(requests.some(url => url.includes('/api/me') || url.includes('/consents') || url.includes('/initial-market'))).toBe(false)
    expect(harness.opened).toContain('https://checkout.stripe.com/c/pay/cs_test')
    expect(harness.opened).toContain('https://billing.stripe.com/p/session/test')
  })
})
