import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { AccountBillingSurface } from '../src/renderer/src/billing/AccountBillingSurface'
import { createCommercialPurchaseAction, createPersonalPurchaseAction } from '../src/renderer/src/billing/format'
import { initialBillingState } from '../src/renderer/src/billing/reducer'
import type { BillingState, MoneySnapshot, PriceSnapshot } from '../src/renderer/src/billing/types'
import {
  createPersonalBillingGateway,
  parsePersonalBillingPresentation,
  PERSONAL_REFERENCE_NOTICE
} from '../src/renderer/src/personal/billing'
import { createCommercialBillingGateway } from '../src/renderer/src/commercial/billing'
import personalPresentation from '../src/shared/billing/personal-billing-presentation.json'
import { App } from '../src/renderer/src/App'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { IPC } from '../src/shared/ipc'
import { LanguagePreferencesProvider } from '../src/renderer/src/language/LanguagePreferencesProvider'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => <section data-language-shared-root="settings" />
}))

const commercialMoney: MoneySnapshot = {
  kind: 'commercial_balance',
  balanceJpy: 1_000,
  estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
  warnLevelByMode: { listen: 20, consecutive: 10, simul: 5 },
  freshness: { kind: 'fresh', computedAt: '2026-08-20T12:34:56Z' }
}

const personalMoney: MoneySnapshot = {
  kind: 'personal_direct_billing',
  balance: 'not_applicable',
  providerBillingLabel: '設定したproviderから直接請求'
}

const commercialPrice: PriceSnapshot = {
  kind: 'commercial_pack',
  amountJpy: 1_000,
  creditSen: 100_000,
  creditExpiresInDays: 180,
  recurring: false,
  taxTreatment: 'tax_included',
  estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
  estimateComputedAt: '2026-08-20T12:34:56Z'
}

function renderSurface(overrides: Partial<React.ComponentProps<typeof AccountBillingSurface>> = {}) {
  return render(
    <AccountBillingSurface
      state={{ ...initialBillingState(), surface: 'open_summary' }}
      money={commercialMoney}
      price={commercialPrice}
      purchaseAction={createCommercialPurchaseAction(1_000, 'ja-JP')}
      locale="ja-JP"
      timeZone="Asia/Tokyo"
      currentLaneLabel="クラウド処理"
      runway={null}
      onPurchaseAction={vi.fn().mockResolvedValue({ kind: 'started', purchaseAttemptId: 'pur_A' })}
      onRecheck={vi.fn()}
      onRetrySnapshot={vi.fn()}
      onReopenCheckout={vi.fn().mockResolvedValue({ kind: 'started', purchaseAttemptId: 'pur_A' })}
      onClose={vi.fn()}
      {...overrides}
    />
  )
}

describe('T103 Phase B shared AccountBillingSurface', () => {
  it('actionがnullでもloading/error shell・close・retryを常設し、旧金額/CTAを出さない', async () => {
    const retry = vi.fn()
    const close = vi.fn()
    const user = userEvent.setup()
    const view = renderSurface({
      state: { ...initialBillingState(), surface: 'open_summary', purchaseUi: { kind: 'loading_snapshot' } },
      money: null,
      price: null,
      purchaseAction: null,
      onRetrySnapshot: retry,
      onClose: close
    })
    expect(screen.getByRole('dialog', { name: '料金と利用状況' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: '料金と利用状況を閉じる' })).toBeEnabled()
    expect(view.container).not.toHaveTextContent('￥1,000')
    expect(screen.queryByText(/Stripeを開く/u)).toBeNull()
    view.rerender(<AccountBillingSurface
      state={{ ...initialBillingState(), surface: 'open_summary', purchaseUi: { kind: 'snapshot_unavailable' } }}
      money={null} price={null} purchaseAction={null} locale="ja-JP" currentLaneLabel="ローカル処理" runway={null}
      onPurchaseAction={vi.fn()} onRecheck={vi.fn()} onRetrySnapshot={retry}
      onReopenCheckout={vi.fn()} onClose={close}
    />)
    await user.click(screen.getByRole('button', { name: '料金情報をもう一度取得' }))
    expect(retry).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('Usage/Price cardに購入判断の必須情報と3 mode見積を表示する', () => {
    renderSurface({ runway: {
      rateCardVersion: 'rate-v1', inputWindowSeconds: 60, refillIntervalSeconds: 5,
      responseHolds: 2, maxTransferRealtimeMultiplier: 4,
      warningThresholds: {
        preSessionMinutes: 90, inSessionMinutes: [20, 10, 5],
        purchasePrompt: { remainingMinutes: [10], onExhaustion: true }
      }
    } })
    expect(screen.getByText('Listen 約100分')).toBeVisible()
    expect(screen.getByText('逐次通訳 約50分')).toBeVisible()
    expect(screen.getByText('同時通訳 約33分')).toBeVisible()
    expect(screen.getByText(/分のクレジット/u)).toHaveTextContent('￥1,000')
    expect(screen.getByText(/チャージ日から180日で失効/u)).toBeVisible()
    expect(screen.getByText(/1回購入・自動更新なし/u)).toBeVisible()
    expect(screen.getByText(/保証時間ではありません/u)).toBeVisible()
    expect(screen.getByText(/予約枠: 入力60秒.*応答枠2件/u)).toBeVisible()
    expect(screen.getByText(/招待制の有料クローズドβ/u)).toHaveTextContent('日本国内の個人向け')
    expect(screen.getByText(/招待制の有料クローズドβ/u)).toHaveTextContent('定期購入・自動チャージなし')
    expect(screen.getByText(/Stripeの外部ブラウザ/u)).toBeVisible()
    expect(screen.getByText(/失効の14日前と3日前/u)).toHaveTextContent('到達は保証されません')
    expect(screen.getByText(/画面共有中/u)).toBeVisible()
    expect(screen.getAllByText(/文字起こしと議事録.*続/u)).toHaveLength(2)
  })

  it.each(['ja-JP', 'en-US', 'ar-EG'] as const)('%sのPriceCardは見積時刻/timezoneとcurrency-name accessible金額を表示する', (locale) => {
    renderSurface({ locale, timeZone: 'Asia/Tokyo' })
    const priceCard = screen.getByRole('heading', { name: '料金と購入' }).closest('section')!
    const accessible = new Intl.NumberFormat(locale, {
      style: 'currency', currency: 'JPY', currencyDisplay: 'name', maximumFractionDigits: 0
    }).format(1_000)
    expect(within(priceCard).getByLabelText(`価格 ${accessible}`)).toBeVisible()
    expect(within(priceCard).getByLabelText(`クレジット ${accessible}`)).toBeVisible()
    const estimate = within(priceCard).getByText(/見積計算:/u).querySelector('time')
    expect(estimate?.textContent).toBe(new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Tokyo'
    }).format(new Date('2026-08-20T12:34:56Z')))
    expect(estimate).toHaveAttribute('aria-label', expect.stringContaining(
      new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Tokyo', timeZoneName: 'short' })
        .formatToParts(new Date()).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT'
    ))
    expect(priceCard).not.toHaveTextContent('2026-08-20T12:34:56Z')
  })

  it('checkout_readyだけtyped reopen actionを表示し、結果を親へ返す', async () => {
    const reopen = vi.fn().mockResolvedValue({ kind: 'started', purchaseAttemptId: 'pur_A' })
    const onResult = vi.fn()
    const user = userEvent.setup()
    renderSurface({
      state: {
        ...initialBillingState(), surface: 'open_summary', activeAttemptId: 'pur_A',
        purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, serverPurchase: 'checkout_ready', watcher: 'active'
      },
      onReopenCheckout: reopen,
      onEditionResult: onResult
    })
    await user.dblClick(screen.getByRole('button', { name: '決済画面をもう一度開く' }))
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1))
    expect(onResult).toHaveBeenCalledWith({ kind: 'started', purchaseAttemptId: 'pur_A' })
  })

  it('単一sheetをdialogとして描画し、固定section順・名前・初期focusを持つ', () => {
    const view = renderSurface()
    const dialog = screen.getByRole('dialog', { name: '料金と利用状況' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: '料金と利用状況' })).toHaveFocus()
    expect([...view.container.querySelectorAll('[data-billing-section]')].map((node) => node.getAttribute('data-billing-section')))
      .toEqual(['summary', 'balance', 'lane', 'price', 'legal', 'purchase-status', 'support'])
    expect(dialog).toHaveAttribute('dir', 'ltr')
  })

  it('Personal CTAは押下前からtruthfulで、課金I/O 0のままunsupportedを1回だけ通知する', async () => {
    const user = userEvent.setup()
    const gateway = createPersonalBillingGateway()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const begin = vi.spyOn(gateway, 'beginPurchase')
    renderSurface({
      money: personalMoney,
      purchaseAction: createPersonalPurchaseAction(),
      onPurchaseAction: gateway.beginPurchase
    })

    expect(screen.getAllByText(PERSONAL_REFERENCE_NOTICE)).toHaveLength(2)
    expect(screen.queryByText(/Stripeを開く/u)).toBeNull()
    const action = screen.getByRole('button', {
      name: 'Personal版の請求方法を確認。自動通訳くん内のチャージは実行されません'
    })
    await user.click(action)
    await user.click(action)
    expect(begin).toHaveBeenCalledTimes(2)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Personal版では自動通訳くん内のチャージは実行されません。クラウド利用料は設定したproviderから直接請求されます。Commercial版ではこの画面からチャージできます。'
    )
    expect(screen.getAllByRole('status').filter((node) => node.textContent?.includes('Personal版では'))).toHaveLength(1)
    fetchSpy.mockRestore()
  })

  it('Commercial CTAはIntl金額・外部browser・会議継続をaccessible nameに含みPersonal説明を持たない', () => {
    renderSurface()
    const visual = new Intl.NumberFormat('ja-JP', {
      style: 'currency', currency: 'JPY', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0
    }).format(1_000)
    const accessible = new Intl.NumberFormat('ja-JP', {
      style: 'currency', currency: 'JPY', currencyDisplay: 'name', maximumFractionDigits: 0
    }).format(1_000)
    expect(screen.getByRole('button', { name: `${accessible}をチャージ。Stripeの外部ブラウザを開きます。会議はこのまま続きます` }))
      .toHaveTextContent(`${visual}チャージ — Stripeを開く`)
    expect(screen.queryByText(PERSONAL_REFERENCE_NOTICE)).toBeNull()
  })

  it('Personal/Commercialは同じshared root・section・landmark構造を使いtruthful actionだけを差分にする', () => {
    const personal = renderSurface({ money: personalMoney, purchaseAction: createPersonalPurchaseAction() })
    const personalSections = [...personal.container.querySelectorAll('[data-billing-section]')].map((node) => node.tagName)
    personal.unmount()
    const commercial = renderSurface()
    expect(commercial.container.querySelector('[data-billing-shared-root="account"]')).toBeTruthy()
    expect([...commercial.container.querySelectorAll('[data-billing-section]')].map((node) => node.tagName)).toEqual(personalSections)
    expect(screen.getAllByRole('heading').map((heading) => heading.getAttribute('aria-level'))).toEqual(['2', '3', '3', '3', '3', '3', '3', '3'])
  })

  it.each([
    ['loading', { purchaseUi: { kind: 'loading_snapshot' }, watcher: 'idle', serverPurchase: null }, '料金情報を確認しています'],
    ['empty', { purchaseUi: { kind: 'snapshot_unavailable' }, watcher: 'idle', serverPurchase: null }, '料金情報を取得できません'],
    ['checkout', { purchaseUi: { kind: 'checkout_open', attemptId: 'pur_A' }, watcher: 'active', serverPurchase: 'checkout_ready' }, 'Stripeでお支払いを進めてください'],
    ['processing', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'active', serverPurchase: 'payment_processing' }, '残高への反映を確認しています'],
    ['credited', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'idle', serverPurchase: 'credited' }, '残高へ反映しました'],
    ['expired', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'idle', serverPurchase: 'expired' }, '決済画面の有効期限が切れました'],
    ['needs-review', { purchaseUi: { kind: 'failed', localSupportReference: 'psr_safe' }, watcher: 'idle', serverPurchase: 'needs_review' }, '反映状況を確認しています'],
    ['delayed', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'delayed', serverPurchase: 'payment_processing' }, '残高への反映に時間がかかっています'],
    ['paused', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'monitoring_paused', serverPurchase: 'payment_processing' }, '自動確認を一時停止しました'],
    ['offline', { purchaseUi: { kind: 'failed', localSupportReference: 'loc_safe' }, watcher: 'transport_error', serverPurchase: null }, '状態を確認できません']
  ] as const)('%s fixtureは色に依存しないstatus textと関連付けを持つ', (_name, patch, expected) => {
    const state = {
      ...initialBillingState(),
      surface: 'open_recovery',
      activeAttemptId: 'pur_A',
      ...patch
    } as BillingState
    renderSurface({ state })
    const status = screen.getByRole('status', { name: '購入状況' })
    expect(status).toHaveTextContent(expected)
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(status).not.toHaveTextContent(/402|webhook|relay|Stripe object|provider/u)
  })

  it.each((['ja-JP', 'en-US', 'ar-EG'] as const).flatMap((locale) => ([
    ['loading_snapshot', { purchaseUi: { kind: 'loading_snapshot' }, watcher: 'idle', serverPurchase: null }],
    ['snapshot_unavailable', { purchaseUi: { kind: 'snapshot_unavailable' }, watcher: 'idle', serverPurchase: null }],
    ['checkout_ready', { purchaseUi: { kind: 'checkout_open', attemptId: 'pur_A' }, watcher: 'active', serverPurchase: 'checkout_ready' }],
    ['payment_processing', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'active', serverPurchase: 'payment_processing' }],
    ['credited', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'idle', serverPurchase: 'credited' }],
    ['expired', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'idle', serverPurchase: 'expired' }],
    ['needs_review', { purchaseUi: { kind: 'failed', localSupportReference: 'psr_safe' }, watcher: 'idle', serverPurchase: 'needs_review' }],
    ['delayed', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'delayed', serverPurchase: 'payment_processing' }],
    ['paused', { purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' }, watcher: 'monitoring_paused', serverPurchase: 'payment_processing' }],
    ['transport_error', { purchaseUi: { kind: 'failed', localSupportReference: 'loc_safe' }, watcher: 'transport_error', serverPurchase: null }]
  ] as const).map(([stateName, patch]) => [locale, stateName, patch] as const)))('%s / %sは同じsection順・dialog AX・locale directionを保つ', (locale, _stateName, patch) => {
    const view = renderSurface({
      locale,
      state: {
        ...initialBillingState(),
        surface: 'open_recovery',
        activeAttemptId: 'pur_A',
        ...patch
      } as BillingState
    })
    const dialog = screen.getByRole('dialog', { name: '料金と利用状況' })
    expect(dialog).toHaveAttribute('dir', locale === 'ar-EG' ? 'rtl' : 'ltr')
    expect(screen.getByRole('status', { name: '購入状況' })).toHaveAttribute('aria-live', 'polite')
    expect([...view.container.querySelectorAll('[data-billing-section]')].map((node) => node.getAttribute('data-billing-section')))
      .toEqual(['summary', 'balance', 'lane', 'price', 'legal', 'purchase-status', 'support'])
  })

  it('Tabをsheet内へtrapし、Escapeで閉じ、unmount時に起点focusへ戻す', async () => {
    const user = userEvent.setup()
    const close = vi.fn()
    const origin = document.createElement('button')
    origin.textContent = '料金を開く'
    document.body.append(origin)
    origin.focus()
    const originRef = createRef<HTMLElement>()
    originRef.current = origin
    const view = renderSurface({ onClose: close, returnFocusRef: originRef })
    const dialog = screen.getByRole('dialog')
    const controls = within(dialog).getAllByRole('button')
    controls.at(-1)?.focus()
    await user.keyboard('{Tab}')
    expect(controls[0]).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(close).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(origin).toHaveFocus()
    origin.remove()
  })

  it('ar-EGではRTL directionを保ち、Intl通貨・時刻を同じ順序で表示する', () => {
    renderSurface({ locale: 'ar-EG' })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('dir', 'rtl')
    const visualMoney = new Intl.NumberFormat('ar-EG', {
      style: 'currency', currency: 'JPY', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0
    }).format(1_000)
    const accessibleMoney = new Intl.NumberFormat('ar-EG', {
      style: 'currency', currency: 'JPY', currencyDisplay: 'name', maximumFractionDigits: 0
    }).format(1_000)
    const visualTime = new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Tokyo'
    }).format(new Date('2026-08-20T12:34:56Z'))
    expect(screen.getByLabelText(accessibleMoney).textContent).toBe(visualMoney)
    expect(dialog.querySelector('time')?.textContent).toBe(visualTime)
  })
})

describe('T103 Phase B edition gateways and Personal fixture', () => {
  it('Personal fixtureはschema/hash/90日/reference-only/legal 4件をfail-close検証する', () => {
    const parsed = parsePersonalBillingPresentation(personalPresentation, new Date('2026-08-21T00:00:00Z'))
    expect(parsed.reference_only).toBe(true)
    expect(parsed.source_catalog_sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect((Date.parse(parsed.expires_at) - Date.parse(parsed.generated_at)) / 86_400_000).toBe(90)
    expect(parsed.legal_documents.map((document) => document.kind).sort()).toEqual([
      'commercial_transactions', 'privacy', 'refund_policy', 'terms'
    ])
    expect(() => parsePersonalBillingPresentation({ ...personalPresentation, reference_only: false }, new Date('2026-08-21T00:00:00Z')))
      .toThrow('invalid_personal_billing_presentation')
    expect(() => parsePersonalBillingPresentation(personalPresentation, new Date('2026-11-19T00:00:00Z')))
      .toThrow('expired_personal_billing_presentation')
  })

  it('Personal gatewayにnetwork/shell/Commercial IPC capabilityがなく、Commercialは注入portだけを呼ぶ', async () => {
    const personal = createPersonalBillingGateway()
    expect(Object.keys(personal).sort()).toEqual(['beginPurchase', 'loadSnapshot'])
    expect(await personal.loadSnapshot()).toMatchObject({ kind: 'personal_direct_billing', balance: 'not_applicable' })
    expect(await personal.beginPurchase()).toEqual({ kind: 'unsupported_in_personal' })

    const port = {
      loadSnapshot: vi.fn().mockResolvedValue(commercialMoney),
      beginPurchase: vi.fn().mockResolvedValue({ kind: 'started', purchaseAttemptId: 'pur_A' })
    }
    const commercial = createCommercialBillingGateway(port)
    expect(await commercial.loadSnapshot()).toBe(commercialMoney)
    expect(await commercial.beginPurchase()).toEqual({ kind: 'started', purchaseAttemptId: 'pur_A' })
    expect(port.loadSnapshot).toHaveBeenCalledTimes(1)
    expect(port.beginPurchase).toHaveBeenCalledTimes(1)
  })
})

describe('S38-3 / T103 App single-sheet integration', () => {
  it('Header/banner/Settingsの3導線が同じsheetを開き、Settings draft/focusとcockpitを復元する', async () => {
    const user = userEvent.setup()
    const listeners = new Map<string, (...args: unknown[]) => void>()
    const { openaiApiKey: _secret, ...safe } = DEFAULT_SETTINGS
    window.cockpit = {
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      getStatus: vi.fn().mockResolvedValue({
        listening: true, processingMode: 'local', cloudActive: false,
        pttReady: true, translatorReady: true
      }),
      getSettings: vi.fn().mockResolvedValue({ ...safe, hasOpenaiKey: false }),
      saveSettings: vi.fn().mockImplementation(async (patch: object) => ({ ...safe, ...patch, hasOpenaiKey: false })),
      historyList: vi.fn().mockResolvedValue({ entries: [], folders: [] }),
      languagePreferencesSnapshot: vi.fn().mockResolvedValue({
        ok: true,
        snapshot: {
          hydration: 'ready',
          preferences: {
            schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en',
            selfLanguageSource: 'system', v1MtimeAtMigration: null
          },
          selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'], pending: false, issue: 'none'
        }
      }),
      languagePreferencesCommand: vi.fn()
    } as never

    const view = render(<LanguagePreferencesProvider><App /></LanguagePreferencesProvider>)
    const headerEntry = await screen.findByRole('button', { name: '料金と利用状況' })
    await user.click(headerEntry)
    expect(await screen.findByRole('dialog', { name: '料金と利用状況' })).toBeVisible()
    expect(view.container.querySelector('.main-region')).toHaveAttribute('inert')
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))

    listeners.get(IPC.M2R.COMMERCIAL_RELAY_EVENT)?.({ type: 'quota_exhausted' })
    const bannerEntry = await screen.findByRole('button', { name: '残高を追加' })
    await user.click(bannerEntry)
    expect(await screen.findByRole('dialog', { name: '料金と利用状況' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '残高を追加' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '⚙ 設定' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    const agenda = screen.getByPlaceholderText('例: 新製品の価格戦略レビュー')
    await user.clear(agenda)
    await user.type(agenda, 'draft survives')
    const settingsEntry = screen.getByRole('button', { name: '料金と利用状況を開く' })
    const settingsDialog = screen.getByRole('dialog', { name: '設定' })
    settingsDialog.scrollTop = 420
    await user.click(settingsEntry)
    expect(await screen.findByRole('dialog', { name: '料金と利用状況' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '設定' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    expect(screen.getByPlaceholderText('例: 新製品の価格戦略レビュー')).toHaveValue('draft survives')
    expect(screen.getByRole('button', { name: '料金と利用状況を開く' })).toHaveFocus()
    expect(screen.getByRole('dialog', { name: '設定' }).scrollTop).toBe(420)
  })
})
