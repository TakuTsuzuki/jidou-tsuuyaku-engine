import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { PowerUpSheet, TipJarSheet } from '../src/renderer/src/billing/SmallSheets'
import { CommercialAccountSettings } from '../src/renderer/src/commercial/account'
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
    expect(screen.getByRole('dialog', { name: 'Boostチケット' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: '閉じる' })).toBeEnabled()
    // The obsolete ¥1,000 pack (credit line + checkout CTA) must not be fabricated; the owner-9 ticket price card is presentation-only.
    expect(view.container).not.toHaveTextContent(/分のクレジット/u)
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
    await user.click(screen.getByRole('button', { name: '閉じる' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('owner-12(β): 料金シートはBoostチケット(1/3/5枚セット)だけを売る。プラン・投げ銭は載せない', async () => {
    const user = userEvent.setup()
    renderSurface({ runway: {
      rateCardVersion: 'rate-v1', inputWindowSeconds: 60, refillIntervalSeconds: 5,
      responseHolds: 2, maxTransferRealtimeMultiplier: 4,
      warningThresholds: {
        preSessionMinutes: 90, inSessionMinutes: [20, 10, 5],
        purchasePrompt: { remainingMinutes: [10], onExhaustion: true }
      }
    } })
    expect(screen.getAllByRole('heading').map((node) => node.textContent)).toEqual(['Boostチケット'])
    expect(screen.queryByText('利用状況と購入条件')).toBeNull()
    expect(screen.queryByText('文字起こし・議事録 約100分')).toBeNull()
    const boost = document.querySelector('[data-billing-section="price"]') as HTMLElement
    expect(within(boost).getByText(/1枚で約1時間、180日有効/u)).toBeVisible()
    // owner-12: ticket sets as rows — 1枚 ¥1,000 / 3枚セット ¥2,850 (5% off) / 5枚セット ¥4,500 (10% off)
    const sets = within(boost).getAllByRole('radio')
    expect(sets.map((el) => el.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(within(boost).getByLabelText('1,000円')).toBeVisible()
    expect(within(boost).getByLabelText('2,850円')).toBeVisible()
    expect(within(boost).getByLabelText('4,500円')).toBeVisible()
    expect(within(boost).getByText('5%お得')).toBeVisible()
    expect(within(boost).getByText('10%お得')).toBeVisible()
    expect(within(boost).getByRole('status')).toHaveTextContent('合計 ￥1,000（税込）')
    await user.click(within(boost).getByRole('radio', { name: /3枚セット/u }))
    expect(within(boost).getByRole('status')).toHaveTextContent('合計 ￥2,850（税込）')
    expect(within(boost).getByRole('status')).toHaveTextContent('約3時間分')
    expect(within(boost).queryByRole('button', { name: '1枚増やす' })).toBeNull()
    expect(within(boost).getByRole('button', { name: '購入は正式提供の開始後に' })).toBeDisabled()
    for (const absent of ['フリー', '月額', 'いまここ', '投げ銭', '法人でのご利用', 'チャージ', 'Free', 'Personal', 'Pro', '3,000円', '9,000円', '30,000円', '3,980円']) {
      expect(screen.queryByText(absent)).toBeNull()
      expect(screen.queryByLabelText(absent)).toBeNull()
    }
    expect(screen.queryByRole('button', { name: /年払い/u })).toBeNull()
    expect(screen.queryByText(/分のクレジット/u)).toBeNull()
    const details = screen.getByText('料金・失効条件').closest('details')!
    expect(details).not.toHaveAttribute('open')
  })

  it('投げ銭シート: 300円から、プリセット3つと任意額、ひとこと、正式提供までは押せない', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<TipJarSheet locale="ja-JP" onClose={onClose} />)
    const sheet = screen.getByRole('dialog', { name: '投げ銭' })
    expect(within(sheet).getByRole('button', { name: '￥300' })).toBeVisible()
    expect(within(sheet).getByRole('button', { name: '￥1,000' })).toBeVisible()
    expect(within(sheet).getByRole('button', { name: /￥550を投げる/u })).toBeDisabled()
    const amount = within(sheet).getByLabelText('金額（円）')
    await user.clear(amount); await user.type(amount, '100')
    expect(within(sheet).getByRole('alert')).toHaveTextContent('￥300以上を入力してください')
    await user.click(within(sheet).getByRole('button', { name: '￥300' }))
    expect(within(sheet).getByRole('button', { name: /￥300を投げる/u })).toBeDisabled()
    expect(within(sheet).getByText(/累計5万円以上で、開発者が1時間/u)).toBeVisible()
    expect(within(sheet).queryByText(/寄付|景品|プレゼント/u)).toBeNull()
    await user.type(within(sheet).getByLabelText('ひとこと（任意）'), 'いつも助かっています')
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })

  it('パワーアップシート: 月額¥500と3行(無制限・おねだりなし・追加機能)。購入は正式提供まで押せない。法人のお問い合わせは押せる', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn(); const onCorporateInquiry = vi.fn()
    render(<PowerUpSheet locale="ja-JP" onClose={onClose} onCorporateInquiry={onCorporateInquiry} />)
    const sheet = screen.getByRole('dialog', { name: 'パワーアップ' })
    expect(within(sheet).getByLabelText('500円')).toBeVisible()
    expect(within(sheet).getByText(/使用時間が無制限に/u)).toBeVisible()
    expect(within(sheet).getByText(/おねだりが出なくなります/u)).toBeVisible()
    expect(within(sheet).getByText(/追加機能（近日追加予定）/u)).toBeVisible()
    expect(within(sheet).queryByText('近日公開')).toBeNull()
    expect(within(sheet).getByRole('button', { name: /月額プランをはじめる/u })).toBeDisabled()
    await user.click(within(sheet).getByRole('button', { name: 'お問い合わせ' }))
    expect(onCorporateInquiry).toHaveBeenCalled()
  })

  it('Commercialはowner-9設計を表示し、正式提供前は決済を開始できない', () => {
    renderSurface()
    expect(screen.queryByRole('button', { name: '正式料金の提供前です' })).toBeNull()
    expect(screen.queryByText(/Stripeを開く/u)).toBeNull()
    expect(screen.getByText(/プレビュー · 購入不可/u)).toBeVisible()
    expect(document.querySelector('[data-pricing-policy="pricing-2026-09-21-owner-14"]')).toBeTruthy()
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
    expect(screen.getAllByRole('heading').map((heading) => heading.getAttribute('aria-level'))).toEqual(['2'])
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
    const lastVisibleControl = screen.getByText('料金・失効条件')
    screen.getByRole('heading', { name: 'Boostチケット' }).focus()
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
    renderSurface({ locale: 'ar-EG', state: { ...initialBillingState(), surface: 'open_recovery' } })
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
    const amounts = screen.getAllByLabelText(accessibleMoney)
    expect(amounts.length).toBeGreaterThan(0)
    for (const amount of amounts) expect(amount.textContent).toBe(visualMoney)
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
    await user.click(screen.getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '残高を追加' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '設定' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '会議' }))
    const agenda = screen.getByPlaceholderText('例：新製品の価格戦略レビュー')
    await user.clear(agenda)
    await user.type(agenda, 'draft survives')
    await user.click(screen.getByRole('button', { name: 'アカウント' }))
    const settingsEntry = screen.getByRole('button', { name: 'チケットを買う…' })
    const settingsScroll = view.container.querySelector('.settings-panel-scroll') as HTMLElement
    settingsScroll.scrollTop = 420
    await user.click(settingsEntry)
    expect(await screen.findByRole('dialog', { name: 'Boostチケット' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '設定' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '閉じる' }))
    expect(await screen.findByRole('dialog', { name: '設定' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'チケットを買う…' })).toHaveFocus()
    expect((view.container.querySelector('.settings-panel-scroll') as HTMLElement).scrollTop).toBe(420)
    await user.click(screen.getByRole('button', { name: '会議' }))
    expect(screen.getByPlaceholderText('例：新製品の価格戦略レビュー')).toHaveValue('draft survives')
  })
})


describe('S68-7 / CORE-7 account hierarchy', () => {
  it('keeps one balance, separates plans and usage, and discloses conversions together', async () => {
    const user = userEvent.setup()
    const auth = { ok: true, value: { signedIn: true, profile: { plan: 'Boost（UIプレビュー）', accountState: 'active' } } }
    window.cockpit = {
      commercialAuth: vi.fn().mockResolvedValue(auth),
      commercialRefreshAccount: vi.fn().mockResolvedValue(auth),
      commercialQuota: vi.fn().mockResolvedValue({ ok: true, value: {
        ...commercialMoney, entitledNow: true, blocked: false,
        computedAt: '2026-08-20T12:34:56Z', expiryFacts: []
      } }),
      commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
      on: vi.fn(() => () => {})
    } as never
    render(<CommercialAccountSettings />)
    expect(await screen.findByText('¥1,000')).toBeVisible()
    expect(screen.queryByText('Boost（UIプレビュー）')).toBeNull()
    expect(screen.queryByText('残高の詳細')).toBeNull()
    expect(screen.getByText('サポート')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '料金と利用状況' }))
    expect(screen.getByRole('heading', { name: '料金と利用状況' })).toBeVisible()
    expect(screen.getByText('Boost（UIプレビュー）')).toBeVisible()
    expect(screen.queryByText('サポート')).toBeNull()
    const detail = screen.getByText('残高の詳細').closest('details')!
    expect(detail).not.toHaveAttribute('open')
    await user.click(screen.getByText('残高の詳細'))
    expect(screen.getByText('文字起こし・議事録 約100分')).toBeVisible()
    expect(screen.getByText('逐次通訳 約50分')).toBeVisible()
    expect(screen.getByText('同時通訳 約33分')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '戻る' }))
    expect(screen.getByText('サポート')).toBeVisible()
    expect(screen.queryByText('残高の詳細')).toBeNull()
    expect(screen.getByRole('button', { name: '料金と利用状況' })).toHaveFocus()
  })
})


import { PlanSheet } from '../src/renderer/src/billing/SmallSheets'
import { ProfileMeters, PricingModelProvider, usePricingModel, usePricingRefresh } from '../src/renderer/src/billing/PricingModelProvider'
import { pricingModelView } from '../src/shared/billing/pricingModel'
import { parsePricingPresentationV2 } from '../src/shared/billing/pricingPresentation'
import tierFixture from './fixtures/pricingModel.json'
const tierPreview = parsePricingPresentationV2({ ...tierFixture, pricingModel: { active: 'tiers', options: ['tiers'] } })!
const tierView = (used: number | null) => pricingModelView(tierPreview, { tier: 'free', localUsedSecondsThisMonth: used, balanceJpy: 2000 })
describe('S71-3 プランシート / S71-4 プロフィールメーター', () => {
  it('プランは縦radio3行、推定時間はデータ由来、主ボタン1つでlaunch gated', async () => {
    const close = vi.fn(); const view = tierView(null)
    if (view.doorB.kind !== 'plans') throw Error('plans')
    render(<PlanSheet plan={view.doorB} locale="ja-JP" onClose={close} />)
    expect(screen.getAllByRole('heading')).toHaveLength(1)
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.getByText('端末内 無制限・同時通訳 約20分/月')).toBeTruthy()
    expect(screen.getByText('端末内 無制限・同時通訳 約4.4時間/月')).toBeTruthy()
    await userEvent.click(screen.getByRole('radio', { name: /ベーシック/ }))
    expect(screen.getByRole('radio', { name: /ベーシック/ })).toBeChecked()
    expect(document.querySelectorAll('.billing-primary-action')).toHaveLength(1)
    expect(document.querySelector('.billing-primary-action')).toBeDisabled()
    await userEvent.keyboard('{Escape}'); expect(close).toHaveBeenCalled()
  })
  it('未計測は上限のみ、計測済みは2.1/4.5、doorsにはメーターを出さない', () => {
    const view = render(<ProfileMeters meters={tierView(null).profileMeters} />)
    expect(screen.getByText('端末内 月4.5時間まで（毎月1日に戻ります）')).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText('クラウド 残高 ￥2,000（約2.2時間）')).toBeTruthy()
    expect(screen.queryByText('毎月1日に更新')).toBeNull()
    view.rerender(<ProfileMeters meters={tierView(7560).profileMeters} />)
    expect(screen.getByText('端末内 今月 2.1 / 4.5 時間（毎月1日に戻ります）')).toBeTruthy()
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '2.1')
    view.rerender(<ProfileMeters meters={pricingModelView(tierPreview, { tier: 'basic', localUsedSecondsThisMonth: null, balanceJpy: 2000 }).profileMeters} />)
    expect(screen.getByText('端末内 無制限')).toBeTruthy()
    expect(screen.queryByText(/毎月/)).toBeNull()
    view.rerender(<ProfileMeters meters={null} />)
    expect(document.querySelector('[data-profile-meters]')).toBeNull()
  })
})


it('S71-2 shared snapshot refresh reuses published balance and updates tier/nudge together', async () => {
  const quota = vi.fn().mockResolvedValue({ ok: true, value: { balanceJpy: 2000 } })
  const auth = vi.fn().mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'basic' } } })
  window.cockpit = { commercialAuth: auth, commercialQuota: quota,
    pricingModelPreview: vi.fn().mockResolvedValue({ model: 'tiers' }) } as never
  function Probe() {
    const view = usePricingModel(); const refresh = usePricingRefresh()
    return <><span data-testid="nudge-eligible">{String(view.tipNudgeEligible)}</span><ProfileMeters /><button onClick={() => refresh(1000)}>Refresh balance</button></>
  }
  render(<PricingModelProvider><Probe /></PricingModelProvider>)
  await waitFor(() => expect(screen.getByTestId('nudge-eligible')).toHaveTextContent('false'))
  expect(screen.getByText('端末内 無制限')).toBeTruthy()
  expect(quota).toHaveBeenCalledTimes(1)
  auth.mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'free' } } })
  await userEvent.click(screen.getByRole('button', { name: 'Refresh balance' }))
  await waitFor(() => expect(screen.getByTestId('nudge-eligible')).toHaveTextContent('true'))
  expect(screen.getByText('クラウド 残高 ￥1,000（約1.1時間）')).toBeTruthy()
  expect(quota).toHaveBeenCalledTimes(1)
})

it.each(['tiers', 'doors'] as const)('S71-4 %s: account balance appears once, with the selected presentation', async (model) => {
  const auth = { ok: true, value: { signedIn: true, profile: { plan: 'free', accountState: 'active' } } }
  window.cockpit = {
    commercialAuth: vi.fn().mockResolvedValue(auth),
    commercialRefreshAccount: vi.fn().mockResolvedValue(auth),
    commercialQuota: vi.fn().mockResolvedValue({ ok: true, value: {
      ...commercialMoney, balanceJpy: 2000, entitledNow: true, blocked: false,
      computedAt: '2026-08-20T12:34:56Z', expiryFacts: []
    } }),
    commercialConsents: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    pricingModelPreview: vi.fn().mockResolvedValue({ model }),
    on: vi.fn(() => () => {})
  } as never
  const { container } = render(<PricingModelProvider><CommercialAccountSettings /></PricingModelProvider>)
  await screen.findByText(model === 'tiers' ? 'クラウド 残高 ￥2,000（約2.2時間）' : '¥2,000')
  expect(container.textContent?.match(/2,000/g)).toHaveLength(1)
  expect(container.querySelectorAll('.commercial-usage-grid')).toHaveLength(model === 'doors' ? 1 : 0)
  expect(container.querySelectorAll('[data-profile-meters]')).toHaveLength(model === 'tiers' ? 1 : 0)
})
