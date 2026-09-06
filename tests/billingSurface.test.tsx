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
import {
  createCommercialBillingGateway,
  createCommercialEditionBillingGateway
} from '../src/renderer/src/commercial/billing'
import personalPresentation from '../src/shared/billing/personal-billing-presentation.json'
import { App } from '../src/renderer/src/App'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { IPC } from '../src/shared/ipc'
import { LanguagePreferencesProvider } from '../src/renderer/src/language/LanguagePreferencesProvider'
import { localProcessing } from '../src/shared/processingState'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => <section data-language-shared-root="settings" />
}))

const commercialMoney: MoneySnapshot = {
  kind: 'commercial_balance',
  balanceJpy: 1_000,
  heldSen: 0,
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
      pricingPresentation="design_preview"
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
      pricingPresentation={null}
      money={null} price={null} purchaseAction={null} locale="ja-JP" currentLaneLabel="ローカル処理" runway={null}
      onPurchaseAction={vi.fn()} onRecheck={vi.fn()} onRetrySnapshot={retry}
      onReopenCheckout={vi.fn()} onClose={close}
    />)
    await user.click(screen.getByRole('button', { name: '料金情報をもう一度取得' }))
    expect(retry).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('owner-8のFIX済み赤字防止型subscription＋prepaid設計と3 mode見積を表示し、旧packを販売しない', async () => {
    const user = userEvent.setup()
    renderSurface({ runway: {
      rateCardVersion: 'rate-v1', inputWindowSeconds: 60, refillIntervalSeconds: 5,
      responseHolds: 2, maxTransferRealtimeMultiplier: 4,
      warningThresholds: {
        preSessionMinutes: 90, inSessionMinutes: [20, 10, 5],
        purchasePrompt: { remainingMinutes: [10], onExhaustion: true }
      }
    } })
    const secondary = screen.getByText('利用状況と購入条件').closest('details')!
    expect(secondary).not.toHaveAttribute('open')
    secondary.setAttribute('open', '')
    expect(screen.getByText('文字起こし・議事録 約100分')).toBeVisible()
    expect(screen.getByText('逐次通訳 約50分')).toBeVisible()
    expect(screen.getByText('同時通訳 約33分')).toBeVisible()
    const priceCard = screen.getByRole('heading', { name: '料金プラン' }).closest('section')!
    expect(within(priceCard).getByText('Free')).toBeVisible()
    expect(within(priceCard).getByText(/端末内：毎月6時間/u)).toBeVisible()
    expect(within(priceCard).getByText('Personal')).toBeVisible()
    expect(within(priceCard).getByText('Pro')).toBeVisible()
    expect(within(priceCard).getByLabelText('3,980円')).toBeVisible()
    const prepaid = within(priceCard).getByRole('list', { name: 'プリペイド価格' })
    for (const amount of ['3,000円', '9,000円', '15,000円', '30,000円']) {
      expect(within(prepaid).getByLabelText(amount)).toBeVisible()
    }
    expect(within(priceCard).queryByText(/分のクレジット/u)).toBeNull()
    expect(within(priceCard).queryByText(/旧検証条件/u)).toBeNull()
    await user.click(within(priceCard).getByRole('button', { name: /年払い/u }))
    expect(within(priceCard).getByRole('button', { name: /年払い/u })).toHaveAttribute('aria-pressed', 'true')
    expect(within(priceCard).getByLabelText('39,800円')).toBeVisible()
    const details = screen.getByText('料金・失効条件').closest('details')!
    expect(details).not.toHaveAttribute('open')
    details.setAttribute('open', '')
    expect(screen.getByText(/保証時間ではありません/u)).toBeVisible()
    expect(screen.getByText('この会議の処理条件')).toBeVisible()
    expect(screen.getByText(/音声の予約範囲 60秒.*同時応答 2件/u)).not.toBeVisible()
    expect(screen.getByText(/プリペイドは決済確認から180日間有効/u)).toHaveTextContent('自動購入は初期OFF')
    expect(screen.getByText(/このプレビューから決済は開始しません/u)).toBeVisible()
    expect(screen.queryByRole('button', { name: '正式料金の提供前です' })).toBeNull()
    expect(screen.queryByText(/重要な会議だけ、高性能モードへ/u)).toBeNull()
    expect(screen.queryByText(/この画面と決済中も、会議・文字起こし・議事録/u)).toBeNull()
  })

  it.each(['ja-JP', 'en-US', 'ar-EG'] as const)('%sのPriceCardはowner-8のFIX価格と見積時刻/timezoneを表示する', (locale) => {
    renderSurface({ locale, timeZone: 'Asia/Tokyo' })
    const priceCard = screen.getByRole('heading', { name: '料金プラン' }).closest('section')!
    for (const amountJpy of [390, 3_000, 3_980, 9_000, 15_000, 30_000]) {
      const accessible = new Intl.NumberFormat(locale, {
        style: 'currency', currency: 'JPY', currencyDisplay: 'name', maximumFractionDigits: 0
      }).format(amountJpy)
      expect(within(priceCard).getByLabelText(accessible)).toBeVisible()
    }
    expect(within(priceCard).queryByRole('button', { name: '3×' })).toBeNull()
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

  it('S38-10: 保留中(held_sen)は利用できる残高と別に一文の説明付きで出し、0のときは出さない', () => {
    const { unmount } = renderSurface({ money: { ...commercialMoney, heldSen: 1_250 } })
    let balance = screen.getByRole('heading', { name: '残高' }).closest('section')!
    balance.closest('details')!.setAttribute('open', '')
    expect(within(balance).getByText('利用できる残高')).toBeVisible()
    expect(within(balance).getByLabelText('1,000円')).toBeVisible()
    expect(within(balance).getByText('保留中')).toBeVisible()
    expect(within(balance).getByLabelText('保留中は最大13円')).toHaveTextContent('最大￥13')
    expect(within(balance).getByText(/会議終了時に実際の利用分だけ確定します。実際の利用を超えて請求されることはありません。/u)).toBeVisible()
    unmount()

    renderSurface({ money: { ...commercialMoney, heldSen: 0 } })
    balance = screen.getByRole('heading', { name: '残高' }).closest('section')!
    expect(within(balance).queryByText('保留中')).toBeNull()
    expect(within(balance).queryByText('利用できる残高')).toBeNull()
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
    expect(dialog).toHaveAttribute('data-billing-presentation', 'decision')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: '料金と利用状況' })).toHaveFocus()
    expect([...view.container.querySelectorAll('[data-billing-section]')].map((node) => node.getAttribute('data-billing-section')))
      .toEqual(['price', 'balance', 'lane', 'legal', 'support'])
    expect(screen.getByText('利用状況と購入条件').closest('details')).not.toHaveAttribute('open')
    expect(dialog).toHaveAttribute('dir', 'ltr')
  })

  it('Personal CTAは押下前からtruthfulで、課金I/O 0のままunsupportedを1回だけ通知する', async () => {
    const user = userEvent.setup()
    const gateway = createPersonalBillingGateway()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const begin = vi.spyOn(gateway, 'beginPurchase')
    renderSurface({
      pricingPresentation: 'personal_reference',
      money: personalMoney,
      purchaseAction: createPersonalPurchaseAction(),
      onPurchaseAction: gateway.beginPurchase
    })

    expect(screen.getAllByText(PERSONAL_REFERENCE_NOTICE)).toHaveLength(1)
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

  it('Commercialはowner-5設計を表示し、正式提供前は決済を開始できない', () => {
    renderSurface()
    expect(screen.queryByRole('button', { name: '正式料金の提供前です' })).toBeNull()
    expect(screen.queryByText(/Stripeを開く/u)).toBeNull()
    expect(screen.getByText(/プレビュー · 購入不可/u)).toBeVisible()
    expect(document.querySelector('[data-pricing-policy="pricing-2026-09-05-owner-8"]')).toBeTruthy()
    expect(screen.queryByText(/検証用の旧課金フロー/u)).toBeNull()
    expect(screen.queryByText(PERSONAL_REFERENCE_NOTICE)).toBeNull()
  })

  it('Personal/Commercialは同じshared root・section・landmark構造を使いtruthful actionだけを差分にする', () => {
    const personal = renderSurface({
      pricingPresentation: 'personal_reference',
      money: personalMoney,
      purchaseAction: createPersonalPurchaseAction()
    })
    const personalSections = [...personal.container.querySelectorAll('[data-billing-section]')].map((node) => node.tagName)
    personal.unmount()
    const commercial = renderSurface()
    expect(commercial.container.querySelector('[data-billing-shared-root="account"]')).toBeTruthy()
    expect([...commercial.container.querySelectorAll('[data-billing-section]')].map((node) => node.tagName)).toEqual(personalSections)
    expect(screen.getAllByRole('heading').map((heading) => heading.getAttribute('aria-level'))).toEqual(['2', '3', '3', '3', '3', '3'])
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
    expect(screen.getByRole('dialog')).toHaveAttribute('data-billing-presentation', 'recovery')
    expect(screen.getByText('ローカルで会議を継続中')).toBeVisible()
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
      .toEqual(['summary', 'price', 'purchase-status', 'balance', 'lane', 'legal', 'support'])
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
    const lastVisibleControl = screen.getByText('利用状況と購入条件')
    screen.getByRole('heading', { name: '料金と利用状況' }).focus()
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(lastVisibleControl).toHaveFocus()
    lastVisibleControl.focus()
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
  it('非live Commercialは通常経路でもowner-5 previewを副作用ゼロで返す', async () => {
    const api = vi.fn(() => {
      throw new Error('preview_must_not_request_runtime_api')
    })
    const gateway = createCommercialEditionBillingGateway(api)

    await expect(gateway.loadSnapshot('ja-JP')).resolves.toEqual({
      presentation: 'design_preview',
      money: null,
      price: null,
      catalogSnapshotId: null,
      purchaseAction: null,
      legalDocuments: []
    })
    expect(api).not.toHaveBeenCalled()
    await expect(gateway.beginPurchase()).resolves.toEqual({
      kind: 'temporarily_unavailable', retryable: true
    })
    await expect(gateway.recheck()).resolves.toBeNull()
    await expect(gateway.reopenCheckout()).resolves.toEqual({
      kind: 'temporarily_unavailable', retryable: true
    })
    await expect(gateway.openLegalDocument('terms', 'preview')).resolves.toBe(false)
    expect(api).not.toHaveBeenCalled()
  })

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
  it('Personalはheaderへ課金CTAを重複させず、banner/Settingsから同じsheetを開いて復元する', async () => {
    const user = userEvent.setup()
    const listeners = new Map<string, (...args: unknown[]) => void>()
    const { openaiApiKey: _secret, ...safe } = DEFAULT_SETTINGS
    window.cockpit = {
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      }),
      getStatus: vi.fn().mockResolvedValue({
        listening: true,
        processingState: localProcessing({ kind: 'checking' }),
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
    await screen.findByRole('button', { name: '設定' })
    expect(screen.queryByRole('button', { name: '料金と利用状況' })).toBeNull()

    listeners.get(IPC.M2R.COMMERCIAL_RELAY_EVENT)?.({ type: 'quota_exhausted' })
    const bannerEntry = await screen.findByRole('button', { name: '残高を追加' })
    await user.click(bannerEntry)
    expect(await screen.findByRole('dialog', { name: '料金と利用状況' })).toBeVisible()
    expect(view.container.querySelector('.main-region')).toHaveAttribute('inert')
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '残高を追加' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '設定' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '会議' }))
    const agenda = screen.getByPlaceholderText('例：新製品の価格戦略レビュー')
    await user.clear(agenda)
    await user.type(agenda, 'draft survives')
    await user.click(screen.getByRole('button', { name: 'アカウント' }))
    const settingsEntry = screen.getByRole('button', { name: '料金と利用状況…' })
    const settingsScroll = view.container.querySelector('.settings-panel-scroll') as HTMLElement
    settingsScroll.scrollTop = 420
    await user.click(settingsEntry)
    expect(await screen.findByRole('dialog', { name: '料金と利用状況' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '設定' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '料金と利用状況を閉じる' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    expect(screen.getByRole('button', { name: '料金と利用状況…' })).toHaveFocus()
    expect((view.container.querySelector('.settings-panel-scroll') as HTMLElement).scrollTop).toBe(420)
    await user.click(screen.getByRole('button', { name: '会議' }))
    expect(screen.getByPlaceholderText('例：新製品の価格戦略レビュー')).toHaveValue('draft survives')
  })
})
