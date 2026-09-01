import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mainHarness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  purchaseOnState: null as ((state: unknown) => void) | null,
  quotaCalls: 0,
  quota: {
    entitledNow: true,
    blocked: false,
    balanceJpy: 1_000,
    estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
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
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) }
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
    install(): void {}
    authState() {
      return {
        signedIn: true,
        profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null }
      }
    }
    beginLogin() { return Promise.resolve({ ok: true, value: undefined }) }
    logout() { return { ok: true, value: undefined } }
    sealAdmission(): void {}
    releaseAdmissionAfterLogout(): void {}
    isAdmissionSealed() { return false }
    purchaseAccountBinding() { return 'acct_fixture' }
    refreshAccount() { return Promise.resolve({ ok: true, value: this.authState() }) }
    quota() {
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
  }
}))

vi.mock('../src/main/commercial/relay/coordinator', () => ({
  CommercialRelayCoordinator: class {
    constructor(_controller: unknown) {}
    stopMeeting() { return Promise.resolve() }
    wakeQuotaRecovery() { return Promise.resolve(false) }
  }
}))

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
    resume() {
      const state = {
        purchaseAttemptId: 'pur_fixture', state: 'payment_processing', watcher: 'active',
        amountJpy: 1_000, creditSen: 1_000, priceVersion: 'v1',
        checkoutExpiresAt: '2026-08-30T00:00:00Z', paidAt: null, creditedAt: null,
        supportReference: null, localSupportReference: null
      }
      mainHarness.purchaseOnState?.(structuredClone(state))
      return Promise.resolve(state)
    }
  }
}))

import { IPC } from '@shared/ipc'
import { createCommercialEdition } from '../src/main/commercial/edition'
import { CommercialAccountSettings, CommercialHeaderStatus } from '../src/renderer/src/commercial/account'

const signedIn = {
  signedIn: true,
  profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null }
}

function installCockpit(redeem: ReturnType<typeof vi.fn>) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  window.cockpit = {
    commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialRefreshAccount: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
    commercialQuota: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        entitledNow: true,
        blocked: false,
        balanceJpy: 1_000,
        estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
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
  mainHarness.quota = {
    entitledNow: true,
    blocked: false,
    balanceJpy: 1_000,
    estimatedSecondsByMode: { listen: 100, consecutive: 50, simul: 30 },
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

    const field = await screen.findByLabelText('招待トークン')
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

    const field = await screen.findByLabelText('招待トークン')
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
    expect(await screen.findByText(/クラウドアカウントを削除しても、このMacの会議履歴は削除されません/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'アカウント削除を要求' }))
    expect(remove).toHaveBeenCalledWith('delete-account')
    expect(await screen.findByRole('status')).toHaveTextContent('削除要求を受け付けました')
  })
})

describe('SPECS Commercial課金表示 / M-3 relay event convergence', () => {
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
    expect(await screen.findByText(/残高 ¥1,000/)).toBeVisible()
    await new Promise((resolve) => window.setTimeout(resolve, 20))

    const before = fixture.deliveredEvents()
    mainHarness.quota = {
      ...mainHarness.quota,
      balanceJpy: 900,
      estimatedSecondsByMode: { listen: 60, consecutive: 30, simul: 20 },
      computedAt: '2026-08-29T00:01:00Z'
    }
    await fixture.commercialRefreshAccount()

    expect(await screen.findByText(/残高 ¥900/)).toBeVisible()
    await new Promise((resolve) => window.setTimeout(resolve, 20))
    expect(fixture.deliveredEvents() - before).toBe(1)
  })

  it('Headerはmoney_snapshot payloadで更新し他relay eventからserver GETを発火しない', async () => {
    const fixture = installRuntimeCockpit()
    render(<CommercialHeaderStatus />)
    expect(await screen.findByText(/残り約2分/)).toBeVisible()
    expect(fixture.commercialQuota).toHaveBeenCalledTimes(1)

    fixture.emit({ type: 'purchase_status', purchase: { state: 'payment_processing' } })
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    expect(fixture.commercialQuota).toHaveBeenCalledTimes(1)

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
    expect(await screen.findByText(/残り約5分/)).toBeVisible()
    expect(fixture.commercialQuota).toHaveBeenCalledTimes(1)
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

    render(<CommercialHeaderStatus status={{ processingMode: 'cloud', llmLocal: false } as never} />)
    expect(await screen.findByText('保存済みのログイン情報を読み込めません')).toBeVisible()
    expect(auth).toHaveBeenCalledTimes(2)
    const button = screen.getByRole('button', { name: 'ログイン' })
    expect(button).toBeEnabled()
    expect(quota).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(login).toHaveBeenCalledOnce())
  })

  it('auth確認待ちでもloginを操作でき、利用状況とcloud可否を未認証としてtruthful表示する', async () => {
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

    render(<CommercialHeaderStatus status={{ processingMode: 'cloud', llmLocal: false } as never} />)
    const button = screen.getByRole('button', { name: 'ログイン' })
    expect(button).toBeEnabled()
    const summary = document.querySelector<HTMLElement>('[data-commercial-header-status]')
    expect(summary).not.toBeNull()
    expect(within(summary!).getAllByRole('button')).toEqual([button])
    const state = within(summary!).getByText('ローカル処理').closest<HTMLElement>('[data-commercial-processing-mode]')
    expect(state).not.toBeNull()
    expect(state).toHaveAttribute('data-commercial-processing-mode', 'local')
    expect(state).toHaveAttribute('data-commercial-cloud-availability', 'login-required')
    expect(summary!.querySelector('.badge')).toBeNull()
    expect(screen.queryByText('ログイン後に利用状況')).not.toBeInTheDocument()
    expect(screen.queryByText(/モード:/u)).not.toBeInTheDocument()
    expect(screen.queryByText(/クラウド利用:/u)).not.toBeInTheDocument()
    expect(screen.queryByText(/クラウド\(ハイパフォーマンス\)/)).not.toBeInTheDocument()

    fireEvent.click(button)
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1))
    expect(quota).not.toHaveBeenCalled()
    resolveAuth({ ok: true, value: { signedIn: false, profile: null } })
    await act(async () => { await auth })
  })

  it('signed-in quota待機を8秒で再確認へ終端し、復旧後だけcloud利用可を表示する', async () => {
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
          warnLevel: null,
          computedAt: '2026-08-31T10:00:00Z',
          expiryFacts: []
        }
      })
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialLogin: vi.fn(),
      commercialQuota: quota,
      on: vi.fn(() => () => undefined)
    } as never

    render(<CommercialHeaderStatus status={{ processingMode: 'cloud', llmLocal: false } as never} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByText('クラウド利用を確認中')).toBeVisible()
    expect(screen.getByRole('button', { name: /料金と利用状況。確認中/u })).toBeEnabled()

    await act(async () => { await vi.advanceTimersByTimeAsync(8_001) })
    const retry = screen.getByRole('button', { name: '再確認' })
    expect(retry).toBeEnabled()
    expect(screen.getByText('ローカル処理')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('利用状況を確認できません')

    fireEvent.click(retry)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(quota).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/残り約2分/)).toBeVisible()
    expect(screen.getByText('クラウド処理')).toBeVisible()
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

  it('認証済みでもentitlement否定またはblockedならcloud利用可へ昇格しない', async () => {
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue({ ok: true, value: signedIn }),
      commercialQuota: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          entitledNow: false,
          blocked: true,
          balanceJpy: 1_000,
          estimatedSecondsByMode: { listen: 120, consecutive: 60, simul: 40 },
          warnLevel: null,
          computedAt: '2026-08-31T10:00:00Z',
          expiryFacts: []
        }
      }),
      on: vi.fn(() => () => undefined)
    } as never
    render(<CommercialHeaderStatus status={{ processingMode: 'cloud', llmLocal: false } as never} />)

    expect(await screen.findByText('ローカル処理')).toBeVisible()
    const state = document.querySelector('[data-commercial-cloud-availability]')
    expect(state).toHaveAttribute('data-commercial-cloud-availability', 'unavailable')
    expect(screen.getByRole('button', { name: /チャージ/u })).toBeEnabled()
    expect(screen.queryByText('クラウド処理')).not.toBeInTheDocument()
  })
})
