import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mainHarness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  purchaseOnState: null as ((state: unknown) => void) | null,
  saleEffectCalls: { catalog: 0, confirm: 0, status: 0, recheck: 0, reopen: 0, legal: 0 },
  externalEffectCalls: { controllerInstall: 0, controllerQuota: 0, shellOpen: 0 },
  quotaCalls: 0,
  quota: {
    entitledNow: true,
    blocked: false,
    balanceJpy: 1_000,
    estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
    warnLevelByMode: { listen: null, consecutive: 20, simul: 10 },
    warnLevel: null as 90 | 20 | 10 | 5 | null,
    computedAt: '2026-08-29T00:00:00Z',
    expiryFacts: [] as unknown[]
  }
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/jido-commercial-loop-test' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString('utf8')
  },
  shell: { openExternal: vi.fn(() => {
    mainHarness.externalEffectCalls.shellOpen += 1
    return Promise.resolve(undefined)
  }) }
}))

vi.mock('../src/main/ipcTrust', () => ({
  trustedIpcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      mainHarness.handlers.set(channel, listener)
    }
  }
}))

vi.mock('../src/main/commercial/config', () => ({
  COMMERCIAL_CHECKOUT_ALLOWED_HOSTS: ['checkout.stripe.com'],
  commercialRuntimeConfig: () => null
}))

vi.mock('../src/main/commercial/auth', () => ({
  CommercialController: class {
    install(): void { mainHarness.externalEffectCalls.controllerInstall += 1 }
    authState() {
      return {
        signedIn: true,
        profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null, featureEntitlements: [] }
      }
    }
    beginLogin() { return Promise.resolve({ ok: true, value: undefined }) }
    logout() { return { ok: true, value: undefined } }
    sealAdmission(): void {}
    releaseAdmissionAfterLogout(): void {}
    isAdmissionSealed() { return false }
    hasStoredAuthority() { return true }
    authorityGeneration() { return 0 }
    setAuthorityLostHandler(): void {}
    purchaseAccountBinding() { return 'acct_fixture' }
    refreshAccount() { return Promise.resolve({ ok: true, value: this.authState() }) }
    quota() {
      mainHarness.externalEffectCalls.controllerQuota += 1
      // Production get_quota stamps computed_at with clock_timestamp(): no two
      // responses ever share a timestamp. The mock must churn the same way or
      // a timestamp-sensitive dedupe would pass here and fail in production.
      mainHarness.quotaCalls += 1
      return Promise.resolve({ ok: true, value: {
        ...structuredClone(mainHarness.quota),
        computedAt: `2026-08-29T00:00:00.${String(mainHarness.quotaCalls).padStart(3, '0')}Z`
      } })
    }
    catalog() { return Promise.resolve({ ok: true, value: {} }) }
    consents() { return Promise.resolve({ ok: true, value: [] }) }
    acceptConsents() { return Promise.resolve({ ok: true, value: undefined }) }
    redeemAdmission() { return Promise.resolve({ ok: true, value: { admitted: true, idempotent: false } }) }
    recordAppBootMeasurement() { return Promise.resolve() }
    hydrateCredential() { return Promise.resolve() }
    handleDeepLink() { return Promise.resolve({ ok: true, value: undefined }) }
  }
}))

vi.mock('../src/main/commercial/relay/coordinator', () => {
  class RelayCoordinator {
    constructor(_controller: unknown) {}
    stopMeeting() { return Promise.resolve() }
    wakeQuotaRecovery() { return Promise.resolve(false) }
  }
  return {
    CommercialRelayCoordinator: RelayCoordinator,
    createEffectZeroCommercialRelay: (controller: unknown) => new RelayCoordinator(controller)
  }
})

vi.mock('../src/main/commercial/billing/purchaseStore', () => ({
  SafeStoragePurchaseStore: class {
    constructor(_path: string, _safeStorage: unknown) {}
  }
}))

vi.mock('../src/main/commercial/billing/purchaseCoordinator', () => ({
  CommercialPurchaseCoordinator: class {
    constructor(dependencies: { onState?: (state: unknown) => void }) {
      mainHarness.purchaseOnState = dependencies.onState ?? null
    }
    openAdmission(): void {}
    dispose(): void {}
    loadCatalog() {
      mainHarness.saleEffectCalls.catalog += 1
      return Promise.resolve({})
    }
    confirm() {
      mainHarness.saleEffectCalls.confirm += 1
      return Promise.resolve({ kind: 'checkout_opened' })
    }
    reopenCheckout() {
      mainHarness.saleEffectCalls.reopen += 1
      return Promise.resolve({ kind: 'checkout_opened' })
    }
    resume() {
      mainHarness.saleEffectCalls.status += 1
      const state = {
        purchaseAttemptId: 'pur_fixture', state: 'payment_processing', watcher: 'active',
        amountJpy: 1_000, creditSen: 1_000, priceVersion: 'v1',
        checkoutExpiresAt: '2026-08-30T00:00:00Z', paidAt: null, creditedAt: null,
        supportReference: null, localSupportReference: null
      }
      mainHarness.purchaseOnState?.(structuredClone(state))
      return Promise.resolve(state)
    }
    recheck() {
      mainHarness.saleEffectCalls.recheck += 1
      return Promise.resolve(null)
    }
    openLegalDocument() {
      mainHarness.saleEffectCalls.legal += 1
      return Promise.resolve(true)
    }
  }
}))

import { IPC } from '@shared/ipc'
import { createCommercialEdition } from '../src/main/commercial/edition'
import { CommercialAccountSettings, CommercialHeaderStatus } from '../src/renderer/src/commercial/account'

const signedIn = {
  signedIn: true,
  profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null, featureEntitlements: [] }
}

function installCockpit(redeem: ReturnType<typeof vi.fn>) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  window.cockpit = {
    commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialRefreshAccount: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialQuota: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        entitledNow: false,
        blocked: false,
        balanceJpy: 1_000,
        estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
        warnLevelByMode: { listen: null, consecutive: 20, simul: 10 },
        warnLevel: null,
        computedAt: '2026-08-29T00:00:00Z',
        expiryFacts: []
      }
    }),
    commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    commercialLogin: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
    commercialRedeemAdmission: redeem,
    on: vi.fn((channel: string, listener: (payload: unknown) => void) => {
      const channelListeners = listeners.get(channel) ?? new Set<(payload: unknown) => void>()
      channelListeners.add(listener)
      listeners.set(channel, channelListeners)
      return () => channelListeners.delete(listener)
    })
  } as never
  return {
    emit(channel: string, payload: unknown): void {
      for (const listener of listeners.get(channel) ?? []) listener(payload)
    }
  }
}

function installRuntimeCockpit() {
  const listeners = new Set<(payload: unknown) => void>()
  const runtime = createCommercialEdition()
  let deliveredEvents = 0
  runtime.setBillingEventSink((event) => {
    if (listeners.size === 0 || deliveredEvents >= 12) return
    deliveredEvents += 1
    queueMicrotask(() => {
      for (const listener of listeners) listener(event)
    })
  })
  runtime.install()

  // Model an already-visible purchase state. A stable resume must not re-publish it.
  mainHarness.purchaseOnState?.({
    purchaseAttemptId: 'pur_fixture', state: 'payment_processing', watcher: 'active',
    amountJpy: 1_000, creditSen: 1_000, priceVersion: 'v1',
    checkoutExpiresAt: '2026-08-30T00:00:00Z', paidAt: null, creditedAt: null,
    supportReference: null, localSupportReference: null
  })

  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = mainHarness.handlers.get(channel)
    if (!handler) throw new Error(`missing handler: ${channel}`)
    return handler({}, ...args)
  }
  const commercialAuth = vi.fn(() => invoke(IPC.R2M.COMMERCIAL_AUTH_GET))
  const commercialRefreshAccount = vi.fn(() => invoke(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH))
  const commercialQuota = vi.fn(() => invoke(IPC.R2M.COMMERCIAL_QUOTA_GET))
  const commercialConsents = vi.fn(() => invoke(IPC.R2M.COMMERCIAL_CONSENTS_GET))
  window.cockpit = {
    commercialAuth,
    commercialRefreshAccount,
    commercialQuota,
    commercialConsents,
    commercialLogin: vi.fn().mockResolvedValue({ ok: true, value: undefined }),
    commercialRedeemAdmission: vi.fn(),
    on: vi.fn((channel: string, listener: (payload: unknown) => void) => {
      if (channel !== IPC.M2R.COMMERCIAL_RELAY_EVENT) return () => undefined
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
  } as never
  return {
    commercialRefreshAccount,
    commercialQuota,
    deliveredEvents: () => deliveredEvents,
    emit(payload: unknown): void {
      for (const listener of listeners) listener(payload)
    }
  }
}

beforeEach(() => {
  mainHarness.handlers.clear()
  mainHarness.purchaseOnState = null
  mainHarness.saleEffectCalls = { catalog: 0, confirm: 0, status: 0, recheck: 0, reopen: 0, legal: 0 }
  mainHarness.externalEffectCalls = { controllerInstall: 0, controllerQuota: 0, shellOpen: 0 }
  mainHarness.quota = {
    entitledNow: true,
    blocked: false,
    balanceJpy: 1_000,
    estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
    warnLevelByMode: { listen: null, consecutive: 20, simul: 10 },
    warnLevel: null,
    computedAt: '2026-08-29T00:00:00Z',
    expiryFacts: []
  }
})

afterEach(() => {
  vi.useRealTimers()
  delete window.cockpit
})

describe('Q22 campaign token renderer consumer', () => {
  it('tokenをrendererに保存せずmain IPCへ1回送信し、成功後に破棄する', async () => {
    const token = 't'.repeat(43)
    const redeem = vi.fn().mockResolvedValue({ ok: true, value: { admitted: true, idempotent: false } })
    installCockpit(redeem)
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)

    await user.click(await screen.findByText('招待コードを使う'))
    const field = screen.getByLabelText('招待トークン')
    expect(field).toHaveAttribute('type', 'password')
    expect(field).toHaveAttribute('autocomplete', 'off')
    await user.type(field, token)
    await user.click(screen.getByRole('button', { name: '招待を確認する' }))

    await waitFor(() => expect(redeem).toHaveBeenCalledTimes(1))
    expect(redeem).toHaveBeenCalledWith(token)
    expect(field).toHaveValue('')
    expect(await screen.findByRole('status')).toHaveTextContent('招待の確認が完了しました')
  })

  it.each([
    ['admission_token_invalid', '招待トークンが無効です'],
    ['admission_campaign_inactive', '招待トークンを利用できません'],
    ['admission_capacity_reached', '今回の受付枠は満員です']
  ])('%sをraw server detailなしの固定copyで表示する', async (code, title) => {
    const redeem = vi.fn().mockResolvedValue({ ok: false, code })
    installCockpit(redeem)
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)

    await user.click(await screen.findByText('招待コードを使う'))
    const field = screen.getByLabelText('招待トークン')
    await user.type(field, 't'.repeat(43))
    await user.click(screen.getByRole('button', { name: '招待を確認する' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(title)
    expect(field).toHaveValue('')
  })
})

describe('commercial support/account lifecycle renderer consumer', () => {
  it('support入力をtyped APIへ渡し、ticket状態を同じ導線で再確認する', async () => {
    installCockpit(vi.fn())
    const create = vi.fn().mockResolvedValue({
      ok: true, value: { ticketId: '00000000-0000-4000-8000-000000000001', state: 'open' }
    })
    const status = vi.fn().mockResolvedValue({
      ok: true, value: { ticketId: '00000000-0000-4000-8000-000000000001', state: 'in_progress' }
    })
    Object.assign(window.cockpit!, {
      commercialSupportCreate: create,
      commercialSupportStatus: status,
      commercialAccountExport: vi.fn(), commercialAccountDelete: vi.fn(), commercialAccountDeleteCancel: vi.fn()
    })
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)
    await user.type(await screen.findByLabelText('連絡先'), 'user@example.jp')
    await user.type(screen.getByLabelText('問い合わせ内容'), '購入状態を確認したい')
    await user.click(screen.getByRole('button', { name: 'チケットを作成' }))
    expect(create).toHaveBeenCalledWith({
      contact: 'user@example.jp', severity: 'normal', summary: '購入状態を確認したい'
    })
    expect(await screen.findByRole('status')).toHaveTextContent('open')
    await user.click(screen.getByRole('button', { name: '状態を更新' }))
    expect(status).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001')
    expect(await screen.findByRole('status')).toHaveTextContent('in_progress')
  })

  it('cloud account deleteはlocal meeting残置copyとtyped confirmationを維持する', async () => {
    installCockpit(vi.fn())
    const remove = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        requestId: '00000000-0000-4000-8000-000000000002',
        cancelUntil: '2026-09-05T00:00:00Z', purgeDueAt: '2026-09-28T00:00:00Z'
      }
    })
    Object.assign(window.cockpit!, {
      commercialSupportCreate: vi.fn(), commercialSupportStatus: vi.fn(),
      commercialAccountExport: vi.fn(), commercialAccountDelete: remove, commercialAccountDeleteCancel: vi.fn()
    })
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)
    await user.click(await screen.findByText('データとアカウント'))
    expect(screen.getByText(/クラウドアカウントを削除しても、このMacの会議履歴は削除されません/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'アカウント削除を要求' }))
    expect(remove).toHaveBeenCalledWith('delete-account')
    expect(await screen.findByRole('status')).toHaveTextContent('削除要求を受け付けました')
  })

  it('削除受付後のlocal cleanup失敗でも取消期限を失敗表示で上書きしない', async () => {
    installCockpit(vi.fn())
    const remove = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        requestId: '00000000-0000-4000-8000-000000000003',
        cancelUntil: '2026-09-05T00:00:00Z',
        purgeDueAt: '2026-09-28T00:00:00Z',
        localCleanupWarning: { code: 'local_cleanup_incomplete' }
      }
    })
    Object.assign(window.cockpit!, {
      commercialSupportCreate: vi.fn(), commercialSupportStatus: vi.fn(),
      commercialAccountExport: vi.fn(), commercialAccountDelete: remove, commercialAccountDeleteCancel: vi.fn()
    })
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)
    await user.click(await screen.findByText('データとアカウント'))
    await user.click(screen.getByRole('button', { name: 'アカウント削除を要求' }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('削除要求を受け付けました')
    expect(status).toHaveTextContent('削除予約と取消期限は有効です')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('SPECS Commercial課金表示 / M-3 relay event convergence', () => {
  it('UIプレビューは認証・quota・shell・購入effectを発火しない', async () => {
    const runtime = createCommercialEdition({
      uiPreviewFixture: true,
      currentLanguageCloudAttempt: () => null
    })
    runtime.install()
    const invoke = (channel: string, ...args: unknown[]) => {
      const handler = mainHarness.handlers.get(channel)
      if (!handler) throw new Error(`missing handler: ${channel}`)
      return handler({}, ...args)
    }

    await invoke(IPC.R2M.COMMERCIAL_AUTH_GET)
    await invoke(IPC.R2M.COMMERCIAL_QUOTA_GET)
    await expect(runtime.resolveBoostEntry?.()).resolves.toMatchObject({
      kind: 'ready',
      proofRevision: '2026-09-04T00:00:00Z:200000'
    })
    await expect(runtime.resolveQuotaState?.('simultaneous', {
      purchaseRecoveryStartedAt: null,
      now: Date.now()
    })).resolves.toEqual({
      state: { kind: 'warning' },
      allowance: { remainingSeconds: 2_000, computedAt: '2026-09-04T00:00:00Z' }
    })
    await invoke(IPC.R2M.COMMERCIAL_BILLING_CATALOG)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, 'catalog_e2e_read_only')
    await invoke(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, { kind: 'terms', version: 'preview' })
    expect(mainHarness.externalEffectCalls).toEqual({
      controllerInstall: 0,
      controllerQuota: 0,
      shellOpen: 0
    })
    expect(mainHarness.saleEffectCalls).toEqual({
      catalog: 0, confirm: 0, status: 0, recheck: 0, reopen: 0, legal: 0
    })
  })

  it('料金policyが非liveの間は旧pack checkout effectへ到達しない', async () => {
    const runtime = createCommercialEdition()
    runtime.install()
    const invoke = (channel: string, ...args: unknown[]) => {
      const handler = mainHarness.handlers.get(channel)
      if (!handler) throw new Error(`missing handler: ${channel}`)
      return handler({}, ...args)
    }

    await expect(invoke(IPC.R2M.COMMERCIAL_BILLING_CATALOG)).resolves.toEqual({
      ok: false,
      code: 'server_unavailable'
    })
    await expect(invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, 'legacy-catalog')).resolves.toEqual({
      kind: 'temporarily_unavailable',
      retryable: false
    })
    await expect(invoke(IPC.R2M.COMMERCIAL_BILLING_REOPEN)).resolves.toEqual({
      kind: 'temporarily_unavailable',
      retryable: false
    })
    expect(mainHarness.saleEffectCalls).toEqual({
      catalog: 0, confirm: 0, status: 0, recheck: 0, reopen: 0, legal: 0
    })
  })

  it('非live authorityは全購入entrypoint・復旧・deep linkの外部効果を0にする', async () => {
    const runtime = createCommercialEdition()
    runtime.install()
    const invoke = (channel: string, ...args: unknown[]) => {
      const handler = mainHarness.handlers.get(channel)
      if (!handler) throw new Error(`missing handler: ${channel}`)
      return handler({}, ...args)
    }

    await invoke(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_CATALOG)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, 'legacy-catalog')
    await invoke(IPC.R2M.COMMERCIAL_BILLING_STATUS)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_RECHECK)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_REOPEN)
    await invoke(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, { kind: 'terms', version: 'legacy' })
    await runtime.recoverPurchase()
    await runtime.handleDeepLink('jidotsuyaku://purchase/return')

    expect(mainHarness.saleEffectCalls).toEqual({
      catalog: 0, confirm: 0, status: 0, recheck: 0, reopen: 0, legal: 0
    })
    expect(mainHarness.externalEffectCalls.shellOpen).toBe(0)
  })

  it('同一quota/purchaseの実イベント再配送はaccount refreshを2回以内で不動点にする', async () => {
    const fixture = installRuntimeCockpit()
    render(<CommercialAccountSettings />)

    await waitFor(() => expect(fixture.commercialRefreshAccount).toHaveBeenCalled())
    await new Promise((resolve) => window.setTimeout(resolve, 50))
    expect(fixture.commercialRefreshAccount.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('relay eventはpublish-free getterだけを読みaccount refreshを再発火しない', async () => {
    const fixture = installRuntimeCockpit()
    render(<CommercialAccountSettings />)
    await waitFor(() => expect(fixture.commercialRefreshAccount).toHaveBeenCalledTimes(1))

    fixture.emit({ type: 'purchase_status', purchase: { state: 'payment_processing' } })
    await waitFor(() => expect(fixture.commercialQuota.mock.calls.length).toBeGreaterThan(1))
    expect(fixture.commercialRefreshAccount).toHaveBeenCalledTimes(1)
  })

  it('quotaが変化した時だけイベントを1回再配送しaccount表示を更新する', async () => {
    const fixture = installRuntimeCockpit()
    render(<CommercialAccountSettings />)
    expect(within(await screen.findByLabelText('現在の利用状況')).getByText('¥1,000')).toBeVisible()
    await new Promise((resolve) => window.setTimeout(resolve, 20))

    const before = fixture.deliveredEvents()
    mainHarness.quota = {
      ...mainHarness.quota,
      balanceJpy: 900,
      estimatedSecondsByMode: { listen: 60, consecutive: 30, simul: 20 },
      computedAt: '2026-08-29T00:01:00Z'
    }
    await fixture.commercialRefreshAccount()

    expect(within(await screen.findByLabelText('現在の利用状況')).getByText('¥900')).toBeVisible()
    await new Promise((resolve) => window.setTimeout(resolve, 20))
    expect(fixture.deliveredEvents() - before).toBe(1)
  })

  it('edition Headerはauth・quota・relayを再解釈せず共有processing表示へ一元化する', async () => {
    const fixture = installRuntimeCockpit()
    const { container } = render(<CommercialHeaderStatus billingMode="simul" />)

    fixture.emit({ type: 'purchase_status', purchase: { state: 'payment_processing' } })
    fixture.emit({
      type: 'money_snapshot',
      money: {
        kind: 'commercial_balance',
        balanceJpy: 900,
        estimatedSecondsByMode: { listen: 300, consecutive: 150, simul: 100 },
        warnLevelByMode: { listen: 20, consecutive: 20, simul: 20 },
        freshness: { kind: 'fresh', computedAt: '2026-08-29T00:01:00Z' }
      }
    })
    act(() => fixture.emit({ type: 'account_invalidated' }))

    expect(container).toBeEmptyDOMElement()
    expect(fixture.commercialQuota).not.toHaveBeenCalled()
    expect(fixture.commercialRefreshAccount).not.toHaveBeenCalled()
  })
})

describe('S54 Commercial未認証readiness', () => {
  it('credential timeoutはfail-visible signed-outとなりlogin/network effect 0のままloginを再開できる', async () => {
    const login = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    const quota = vi.fn()
    const auth = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        value: { signedIn: false, profile: null, credentialStatus: 'loading' }
      })
      .mockResolvedValue({
        ok: true,
        value: { signedIn: false, profile: null, credentialStatus: 'unavailable' }
      })
    window.cockpit = {
      commercialAuth: auth,
      commercialLogin: login,
      commercialQuota: quota,
      on: vi.fn(() => () => undefined)
    } as never

    render(<CommercialAccountSettings />)
    expect(await screen.findByText('保存済みのログイン情報を読み込めません')).toBeVisible()
    expect(auth).toHaveBeenCalledTimes(2)
    const button = screen.getByRole('button', { name: 'ブラウザでログイン' })
    expect(button).toBeEnabled()
    expect(quota).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(login).toHaveBeenCalledOnce())
  })

  it('auth確認待ちでもAccountのloginを操作でき、quota effectは発火しない', async () => {
    let resolveAuth!: (value: unknown) => void
    const auth = new Promise((resolve) => { resolveAuth = resolve })
    const login = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    const quota = vi.fn()
    window.cockpit = {
      commercialAuth: vi.fn(() => auth),
      commercialLogin: login,
      commercialQuota: quota,
      on: vi.fn(() => () => undefined)
    } as never

    render(<CommercialAccountSettings />)
    const button = screen.getByRole('button', { name: 'ブラウザでログイン' })
    expect(button).toBeEnabled()
    expect(screen.getByText(/端末内の処理はログインなしで使えます/u)).toBeVisible()

    fireEvent.click(button)
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1))
    expect(quota).not.toHaveBeenCalled()
    resolveAuth({ ok: true, value: { signedIn: false, profile: null } })
    await act(async () => { await auth })
  })

  it('signed-in quota待機を8秒でAccountの再確認へ終端し、復旧後に利用状況を表示する', async () => {
    vi.useFakeTimers()
    let resolveQuota!: (value: unknown) => void
    const pendingQuota = new Promise((resolve) => { resolveQuota = resolve })
    const quota = vi.fn()
      .mockImplementationOnce(() => pendingQuota)
      .mockResolvedValueOnce({
        ok: true,
        value: {
          entitledNow: true,
          blocked: false,
          balanceJpy: 1_000,
          estimatedSecondsByMode: { listen: 120, consecutive: 60, simul: 40 },
          warnLevelByMode: { listen: null, consecutive: 20, simul: 10 },
          warnLevel: null,
          computedAt: '2026-08-31T10:00:00Z',
          expiryFacts: []
        }
      })
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialRefreshAccount: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialLogin: vi.fn(),
      commercialQuota: quota,
      commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      on: vi.fn(() => () => undefined)
    } as never

    render(<CommercialAccountSettings />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })

    await act(async () => { await vi.advanceTimersByTimeAsync(8_001) })
    const retry = screen.getByRole('button', { name: '再試行' })
    expect(retry).toBeEnabled()
    expect(screen.getByRole('alert')).toHaveTextContent('サーバに接続できません')

    fireEvent.click(retry)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(quota).toHaveBeenCalledTimes(2)
    expect(within(screen.getByLabelText('現在の利用状況')).getByText('¥1,000')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '料金と利用状況' }))
    fireEvent.click(screen.getByText('残高の詳細'))
    expect(screen.getByText('文字起こし・議事録 約2分')).toBeVisible()
    resolveQuota({ ok: false, code: 'server_unavailable' })
    vi.useRealTimers()
  })

  it('account未認証ではrefresh/quota/consent effect 0、login失敗後も再操作できる', async () => {
    const login = vi.fn()
      .mockRejectedValueOnce(new Error('open failed'))
      .mockResolvedValueOnce({ ok: true, value: undefined })
    const refreshAccount = vi.fn()
    const quota = vi.fn()
    const consents = vi.fn()
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: { signedIn: false, profile: null } }),
      commercialLogin: login,
      commercialRefreshAccount: refreshAccount,
      commercialQuota: quota,
      commercialConsents: consents,
      on: vi.fn(() => () => undefined)
    } as never
    const user = userEvent.setup()
    render(<CommercialAccountSettings />)

    const button = await screen.findByRole('button', { name: 'ブラウザでログイン' })
    expect(refreshAccount).not.toHaveBeenCalled()
    expect(quota).not.toHaveBeenCalled()
    expect(consents).not.toHaveBeenCalled()
    await user.click(button)
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(button).toBeEnabled()
    await user.click(button)
    expect(login).toHaveBeenCalledTimes(2)
  })

  it('認証済みAccountはblocked quotaを処理モード可否へ再投影しない', async () => {
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialRefreshAccount: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialQuota: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          entitledNow: false,
          blocked: true,
          balanceJpy: 1_000,
          estimatedSecondsByMode: { listen: 120, consecutive: 60, simul: 40 },
          warnLevelByMode: { listen: null, consecutive: 20, simul: 10 },
          warnLevel: null,
          computedAt: '2026-08-31T10:00:00Z',
          expiryFacts: []
        }
      }),
      commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      on: vi.fn(() => () => undefined)
    } as never
    render(<CommercialAccountSettings />)

    expect(await screen.findByLabelText('現在の利用状況')).toBeVisible()
    expect(screen.queryByText(/クラウド利用可/u)).not.toBeInTheDocument()
    expect(document.querySelector('[data-commercial-processing-mode]')).toBeNull()
  })
})
