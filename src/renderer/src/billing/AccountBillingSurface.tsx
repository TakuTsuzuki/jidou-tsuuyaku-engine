import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'

import { balancePresentation, formatInstant, formatJpy } from './format'
import type {
  BillingEditionResult,
  BillingState,
  ConsentDocument,
  MoneySnapshot,
  PriceSnapshot,
  PurchaseActionPresentation,
  CommercialRunwaySnapshot
} from './types'
import {
  PERSONAL_REFERENCE_NOTICE,
  PERSONAL_UNSUPPORTED_NOTICE
} from '../personal/billing'
import { CURRENT_COMMERCIAL_PRICING_PREVIEW } from '@shared/commercialPricingPreview'
import { clampTicketQuantity, decidePurchaseDraft, TICKET_QUANTITY_RANGE, type PurchaseDraft } from '@shared/billing/purchaseDraft'
import { useUiLanguage } from '../language/UiLanguageProvider'

export interface AccountBillingSurfaceProps {
  pricingPresentation: 'design_preview' | 'live_catalog' | 'personal_reference' | null
  state: BillingState
  money: MoneySnapshot | null
  price: PriceSnapshot | null
  purchaseAction: PurchaseActionPresentation | null
  locale: string
  timeZone?: string
  currentLaneLabel: string
  meetingActive?: boolean
  runway: CommercialRunwaySnapshot | null
  onPurchaseAction(): BillingEditionResult | Promise<BillingEditionResult>
  onEditionResult?(result: BillingEditionResult): void
  onReopenCheckout(): BillingEditionResult | Promise<BillingEditionResult>
  onRecheck(): void
  onRetrySnapshot(): void
  legalDocuments?: readonly ConsentDocument[]
  onOpenLegalDocument?(kind: ConsentDocument['kind'], version: string): boolean | Promise<boolean>
  onClose(): void
  returnFocusRef?: RefObject<HTMLElement | null>
  /** S70: a tip nudge opens the sheet on 応援. */
  initialPurchaseKind?: 'tickets' | 'monthly' | 'support'
  /** Owner 2026-09-12 rev5: which plan card carries the 「いまここ」 marker. Corporate is never marked. */
  currentPlan?: 'free' | 'monthly'
  /** Corporate use is an inquiry (lead), not a plan. */
  onCorporateInquiry?(): void
}

interface StatusCopy {
  title: string
  detail: string
}

const STATUS_COPY = {
  loading: {
    title: '料金情報を確認しています',
    detail: 'そのままお待ちください。'
  },
  empty: {
    title: '料金情報を取得できません',
    detail: '会議はそのまま続行できます。少し待ってから再確認してください。'
  },
  checkout: {
    title: 'Stripeでお支払いを進めてください',
    detail: '支払い後はこの画面で残高への反映を確認します。'
  },
  processing: {
    title: '残高への反映を確認しています',
    detail: '画面を閉じても確認は続きます。'
  },
  credited: {
    title: '残高へ反映しました',
    detail: '通訳の再接続は自動で確認します。同時通訳は自動再開しません。'
  },
  expired: {
    title: '決済画面の有効期限が切れました',
    detail: '必要な場合は新しい決済画面を開いてください。'
  },
  review: {
    title: '反映状況を確認しています',
    detail: '重複して購入せず、この画面から再確認してください。'
  },
  delayed: {
    title: '残高への反映に時間がかかっています',
    detail: '重複して購入せず、自動確認をそのままお待ちください。'
  },
  paused: {
    title: '自動確認を一時停止しました',
    detail: '「もう一度確認」から再開できます。'
  },
  offline: {
    title: '状態を確認できません',
    detail: 'ネットワークを確認し、後でもう一度確認してください。'
  },
  idle: {
    title: '購入状況はありません',
    detail: '必要なときにこの画面から料金と利用状況を確認できます。'
  }
} as const satisfies Record<string, StatusCopy>

const STATUS_COPY_EN = {
  loading: { title: 'Checking pricing', detail: 'Please wait.' },
  empty: { title: 'Pricing is unavailable', detail: 'Your meeting can continue. Try again in a moment.' },
  checkout: { title: 'Complete payment in Stripe', detail: 'We will confirm the balance here after payment.' },
  processing: { title: 'Confirming your balance', detail: 'Confirmation continues if you close this window.' },
  credited: { title: 'Balance updated', detail: 'Cloud processing will reconnect automatically. Simultaneous interpretation will not restart automatically.' },
  expired: { title: 'Checkout expired', detail: 'Open a new checkout if you still need it.' },
  review: { title: 'Checking payment status', detail: 'Do not purchase twice. Check again from this window.' },
  delayed: { title: 'Balance update is taking longer than expected', detail: 'Do not purchase twice. Automatic checks will continue.' },
  paused: { title: 'Automatic checks paused', detail: 'Select “Check again” to resume.' },
  offline: { title: 'Could not check the status', detail: 'Check your connection and try again later.' },
  idle: { title: 'No purchase in progress', detail: 'Review plans and usage here whenever you need them.' }
} as const satisfies Record<string, StatusCopy>

function statusCopy(state: BillingState, language: UiLanguage = 'ja'): StatusCopy {
  const copy = Object.fromEntries(Object.entries(STATUS_COPY).map(([key, value]) => {
    const en = STATUS_COPY_EN[key as keyof typeof STATUS_COPY_EN]
    return [key, { title: uiText(language, value.title, en.title), detail: uiText(language, value.detail, en.detail) }]
  }))
  if (state.watcher === 'delayed') return copy.delayed
  if (state.watcher === 'monitoring_paused') return copy.paused
  if (state.watcher === 'transport_error') return copy.offline
  if (state.purchaseUi.kind === 'loading_snapshot') return copy.loading
  if (state.purchaseUi.kind === 'snapshot_unavailable') return copy.empty
  if (state.serverPurchase === 'credited') return copy.credited
  if (state.serverPurchase === 'expired') return copy.expired
  if (state.serverPurchase === 'needs_review') return copy.review
  if (state.serverPurchase === 'payment_processing') return copy.processing
  if (state.serverPurchase === 'checkout_ready' || state.purchaseUi.kind === 'checkout_open') {
    return copy.checkout
  }
  return copy.idle
}

function directionFor(locale: string): 'ltr' | 'rtl' {
  return /^(?:ar|fa|he|ur)(?:-|$)/iu.test(locale) ? 'rtl' : 'ltr'
}

function billingStateName(state: BillingState): string {
  if (state.watcher === 'delayed') return 'delayed'
  if (state.watcher === 'monitoring_paused') return 'paused'
  if (state.watcher === 'transport_error') return 'offline'
  if (state.purchaseUi.kind === 'loading_snapshot') return 'loading'
  if (state.purchaseUi.kind === 'snapshot_unavailable') return 'empty'
  if (state.serverPurchase === 'payment_processing') return 'processing'
  return state.serverPurchase ?? 'idle'
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((element) => {
    if (element.getAttribute('aria-hidden') === 'true') return false
    const closedDisclosure = element.closest<HTMLDetailsElement>('details:not([open])')
    return !closedDisclosure || (element.tagName === 'SUMMARY' && element.parentElement === closedDisclosure)
  })
}

export function AccountBillingSurface({
  pricingPresentation,
  state,
  money,
  price,
  purchaseAction,
  locale,
  timeZone,
  currentLaneLabel,
  meetingActive = false,
  runway,
  onPurchaseAction,
  onEditionResult,
  onReopenCheckout,
  onRecheck,
  onRetrySnapshot,
  legalDocuments = [],
  onOpenLegalDocument,
  onClose,
  returnFocusRef,
  initialPurchaseKind = 'tickets',
  currentPlan = 'free',
  onCorporateInquiry
}: AccountBillingSurfaceProps): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const titleId = useId()
  const dialogRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [announcement, setAnnouncement] = useState<string | null>(null)
  const [reopening, setReopening] = useState(false)
  const reopenFlightRef = useRef(false)
  const reopenBlockedUntilRef = useRef(0)
  const purchaseStatus = statusCopy(state, uiLanguage.language)
  const purchaseState = billingStateName(state)
  const recovery = state.surface === 'open_recovery'
  const showPurchaseStatus = recovery || purchaseState !== 'idle' || announcement !== null
  const balance = money ? balancePresentation(money, locale, uiLanguage.language) : null
  const formattedMoney = balance?.available ?? null
  const confirmedAt = money?.kind === 'commercial_balance' && money.freshness.kind !== 'unavailable'
    ? formatInstant(money.freshness.computedAt, locale, timeZone)
    : null

  useEffect(() => {
    headingRef.current?.focus()
    return () => returnFocusRef?.current?.focus({ preventScroll: true })
  }, [returnFocusRef])

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialogRef.current) return
    const controls = focusableElements(dialogRef.current)
    if (controls.length === 0) {
      event.preventDefault()
      headingRef.current?.focus()
      return
    }
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  async function handlePurchaseAction(): Promise<void> {
    try {
      const result = await onPurchaseAction()
      onEditionResult?.(result)
      if (result.kind === 'unsupported_in_personal') {
        setAnnouncement(t(PERSONAL_UNSUPPORTED_NOTICE, 'Top-ups are not sold in Personal. Your cloud provider bills you directly.'))
      } else if (result.kind === 'temporarily_unavailable') {
        setAnnouncement(t('現在、決済画面を開けません。少し待ってからもう一度お試しください。', 'Checkout is unavailable right now. Try again in a moment.'))
      } else if (result.kind === 'consent_required') {
        setAnnouncement(t('購入前に最新の文書への同意が必要です。', 'Accept the latest terms before purchasing.'))
      } else if (result.kind === 'catalog_changed') {
        setAnnouncement(t('料金情報が更新されました。内容を確認してからもう一度お試しください。', 'Pricing has changed. Review it before trying again.'))
      }
    } catch {
      setAnnouncement(t('決済画面を開けませんでした。会議はそのまま続行できます。', 'Could not open checkout. Your meeting can continue.'))
    }
  }

  async function handleReopen(): Promise<void> {
    if (reopenFlightRef.current || Date.now() < reopenBlockedUntilRef.current) return
    reopenFlightRef.current = true
    reopenBlockedUntilRef.current = Date.now() + 500
    setReopening(true)
    try {
      const result = await onReopenCheckout()
      onEditionResult?.(result)
      if (result.kind !== 'started') {
        setAnnouncement(t('決済画面を再表示できませんでした。状態を再確認してください。', 'Could not reopen checkout. Check the status again.'))
      }
    } catch {
      setAnnouncement(t('決済画面を再表示できませんでした。状態を再確認してください。', 'Could not reopen checkout. Check the status again.'))
    } finally {
      reopenFlightRef.current = false
      setReopening(false)
    }
  }

  async function handleLegal(kind: ConsentDocument['kind'], version: string): Promise<void> {
    const opened = await onOpenLegalDocument?.(kind, version)
    if (opened !== true) setAnnouncement(t('この文書を開けませんでした。時間をおいてもう一度お試しください。', 'Could not open this document. Try again later.'))
  }

  const modeEstimate = (seconds: number): string => seconds < 60
    ? t('1分未満', 'under 1 min')
    : t("約{0}分", "about {0} min", { 0: Math.floor(seconds / 60) })
  const modeRows = money?.kind === 'commercial_balance'
    ? money.estimatedSecondsByMode
    : price?.estimatedSecondsByMode
  const amount = price ? formatJpy(price.amountJpy, locale) : null
  const credit = price ? formatJpy(price.creditSen / 100, locale) : null
  const estimateComputedAt = price ? formatInstant(price.estimateComputedAt, locale, timeZone) : null

  const accessibleActionLabel = purchaseAction?.kind === 'commercial_checkout'
    ? t("{0}をチャージ。{1}", "Top up {0}. {1}", { 0: purchaseAction.accessibleAmount, 1: purchaseAction.accessibleDescription })
    : purchaseAction
      ? t("{0}。{1}", "{0}. {1}", { 0: purchaseAction.visibleLabel, 1: purchaseAction.accessibleDescription })
      : undefined
  const designPreview = pricingPresentation === 'design_preview'
  const currentPricing = CURRENT_COMMERCIAL_PRICING_PREVIEW
  // S68-7 purchase drafts. Three orthogonal things to buy (owner 2026-09-12 rev5): the monthly plan, Boost tickets, a tip.
  // Each section keeps its own composer; `purchaseKind` is only which one the hosted checkout will receive (S68-6).
  const [purchaseKind, setPurchaseKind] = useState<'tickets' | 'monthly' | 'support'>(initialPurchaseKind)
  const [ticketQuantity, setTicketQuantity] = useState(1)
  const [supportText, setSupportText] = useState('550')
  const parseAmount = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))
  const supportTerms = (currentPricing?.support.terms ?? []).filter((term) => term.cadence === 'one_time').map((term) => ({ ...term, minJpy: Math.max(term.minJpy, 500) }))
  const monthlyTerm = (currentPricing?.support.terms ?? []).find((term) => term.cadence === 'monthly') ?? null
  const decide = (draft: PurchaseDraft) => currentPricing ? decidePurchaseDraft(draft, {
    ticketPriceJpy: currentPricing.boost.ticketPriceJpy, ticketCreditSen: currentPricing.boost.creditSen,
    topUp: currentPricing.boost.topUp, topUpHighAmountJpy: currentPricing.boost.topUpHighAmountDoubleConfirmationJpy,
    support: [...supportTerms, ...(monthlyTerm ? [monthlyTerm] : [])], supportHighAmountJpy: currentPricing.support.highAmountDoubleConfirmationJpy
  }) : null
  const ticketDecision = decide({ kind: 'tickets', quantity: ticketQuantity })
  const supportDecision = decide({ kind: 'support', amountJpy: parseAmount(supportText), cadence: 'one_time' })
  const monthlyDecision = currentPricing?.monthlyPlan ? decide({ kind: 'support', amountJpy: currentPricing.monthlyPlan.priceJpy, cadence: 'monthly' }) : null
  const tipSectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (initialPurchaseKind === 'support') tipSectionRef.current?.scrollIntoView({ block: 'start' })
  }, [initialPurchaseKind])
  const launchGate = designPreview && <button className="billing-primary-action" type="button" disabled aria-disabled="true">{t('購入は正式提供の開始後に', 'Purchasing opens at launch')}</button>
  const here = <span className="pricing-here">{t('いまここ', 'You are here')}</span>

  return (
    <aside
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={state.purchaseUi.kind === 'loading_snapshot'}
      data-billing-shared-root="account"
      data-billing-state={billingStateName(state)}
      data-billing-presentation={recovery ? 'recovery' : 'decision'}
      dir={directionFor(locale)}
      onKeyDown={handleKeyDown}
    >
      <p className="billing-eyebrow">{recovery ? t('会議の回復', 'Meeting recovery') : t("クラウド", "Cloud")}</p>
      <h2 id={titleId} ref={headingRef} tabIndex={-1} aria-level={2}>{t('料金と利用状況', 'Plans & usage')}</h2>
      <button type="button" onClick={onClose} aria-label={t('料金と利用状況を閉じる', 'Close plans and usage')}><span aria-hidden="true">×</span></button>

      {(recovery || meetingActive) && <section data-billing-section="summary">
        <h3 aria-level={3}>{recovery ? t('ローカルで会議を継続中', 'Meeting continues on-device') : t('会議はそのまま続きます', 'Your meeting keeps running')}</h3>
        <p>{recovery
          ? t('同時通訳は停止中です。追加後も自動では再開しません。', 'Simultaneous interpretation is stopped and will not restart automatically after a top-up.')
          : t("購入してもクラウドや同時通訳は自動で開始しません。", "Purchasing does not start Cloud or simultaneous interpretation.")}</p>
      </section>}

      <section data-billing-section="price" data-billing-truthful="edition">
        <h3 aria-level={3}>{designPreview ? t('料金プラン', 'Plans') : t('料金と購入', 'Pricing & purchase')}</h3>
        <div className="billing-offer-lead">
          {designPreview && <>
            <p className="billing-offer-kind is-sandbox">{t('プレビュー · 購入不可', 'Preview · Checkout unavailable')}</p>
            {currentPricing
              ? <div className="current-pricing-preview" data-pricing-policy={currentPricing.policyVersion}>
                <div className="pricing-plan-grid" data-current-plan={currentPlan}>
                  <article data-plan="free" aria-current={currentPlan === 'free' ? 'true' : undefined}>
                    <div><strong>{t('フリー', 'Free')}</strong>{currentPlan === 'free' && here}</div>
                    <p><b aria-label={formatJpy(0, locale).accessible}>{formatJpy(0, locale).visual}</b><span>{t(' / 月', ' / month')}</span></p>
                    <ul>
                      <li>{t('文字起こし・翻訳・議事録・通訳を、このMacの中で。', 'Transcription, translation, minutes and interpretation, on this Mac.')}</li>
                      <li>{t('ときどき、開発者からおねだりが届きます。', 'Now and then the developer asks for a tip.')}</li>
                    </ul>
                  </article>
                  <article className="is-recommended" data-plan="monthly" aria-current={currentPlan === 'monthly' ? 'true' : undefined}>
                    <div><strong>{t('月額', 'Monthly')}</strong>{currentPlan === 'monthly' && here}</div>
                    {currentPricing.monthlyPlan && <p><b aria-label={formatJpy(currentPricing.monthlyPlan.priceJpy, locale).accessible}>{formatJpy(currentPricing.monthlyPlan.priceJpy, locale).visual}</b><span>{t(' / 月（税込）', ' / month (tax included)')}</span></p>}
                    <ul>
                      <li>{t('おねだりが出なくなります。設定でオン・オフを選べます。', 'The tip asks stop. You can switch them on or off in Settings.')}</li>
                      <li>{t('開発者を毎月支えます。いつでもやめられます。', 'Supports the developer monthly. Cancel any time.')}</li>
                    </ul>
                    {currentPricing.monthlyPlan && <button type="button" className="link pricing-plan-action" aria-pressed={purchaseKind === 'monthly'} onClick={() => setPurchaseKind('monthly')}>{t('月額で始める', 'Start monthly')}</button>}
                  </article>
                  <article className="pricing-ask" data-pricing-ask="corporate" data-plan="corporate">
                    <div><strong>{t('法人でのご利用', 'For organizations')}</strong></div>
                    <p><b>{t('お問い合わせ', 'Ask us')}</b></p>
                    <ul>
                      <li>{t('このアプリは個人利用向けです。', 'This app is for personal use.')}</li>
                      <li>{t('社内導入や議事録システムの構築は、ご相談ください。', 'For company rollouts or a minutes system built for you, get in touch.')}</li>
                    </ul>
                    {onCorporateInquiry && <button type="button" className="link pricing-ask-action" onClick={onCorporateInquiry}>{t('法人利用のお問い合わせ', 'Contact us about organizational use')}</button>}
                  </article>
                </div>
                {purchaseKind === 'monthly' && monthlyDecision?.kind === 'ready' && <div className="pricing-purchase" data-billing-purchase-kind="monthly">
                  <p className="pricing-summary" role="status">
                    <strong>{t('月額 {0}（税込）', 'Monthly {0} (tax included)', { 0: formatJpy(monthlyDecision.totalJpy, locale).visual })}</strong>
                    <span>{t('残高は増えません（対価としてお受けします）', 'Does not add balance (received as consideration)')}</span>
                  </p>
                  {launchGate}
                </div>}
              </div>
              : <p className="current-pricing-preview" data-pricing-policy="unavailable">{t('価格表を表示できません', 'The price list is unavailable')}</p>}
          </>}
          {purchaseAction?.kind === 'personal_billing_explanation' && <p>{t(PERSONAL_REFERENCE_NOTICE, 'Reference only. Personal cannot purchase this top-up.')}</p>}
          {price && !designPreview && <>
            <p className="billing-offer-amount" aria-label={t("価格 {0}", "Price {0}", { 0: amount!.accessible })}><strong>{amount!.visual}</strong><span>{price.taxTreatment === 'tax_included' ? t('税込', 'tax included') : price.taxTreatment === 'tax_exempt' ? t('非課税', 'tax exempt') : t('税別', 'tax excluded')}</span></p>
            <p aria-label={t("クレジット {0}", "Credit {0}", { 0: credit!.accessible })}>{t("{0}分のクレジット · 180日有効 · 1回購入", "{0} credit · valid for 180 days · one-time purchase", { 0: credit!.visual })}</p>
          </>}
          {purchaseAction && !designPreview && <button className="billing-primary-action" type="button" aria-label={accessibleActionLabel} onClick={() => void handlePurchaseAction()}>
            {purchaseAction.visibleLabel}
          </button>}
          {state.purchaseUi.kind === 'snapshot_unavailable' &&
            <button className="billing-primary-action" type="button" onClick={onRetrySnapshot}>{t('料金情報をもう一度取得', 'Reload pricing')}</button>}
        </div>
        {(designPreview || price) && <details className="billing-offer-details">
          <summary>{t('料金・失効条件', 'Pricing and expiry')}</summary>
          <div>
            {designPreview && <p>{t('月額はいつでも解約できます。日割りの返金はありません。Boostチケットは決済確認から180日間有効です。投げ銭は残高になりません。返金は未使用分のみで、投げ銭の対価は提供開始後は返金できません。自動購入は初期OFFです。', 'Cancel the monthly plan any time; no prorated refunds. Boost tickets are valid for 180 days after payment confirmation. Tips do not add balance. Refunds cover only the unused portion; tip consideration is non-refundable once service has started. Automatic purchase is off by default.')}</p>}
            {estimateComputedAt && <p>{t('見積計算', 'Estimate calculated')}: <time dateTime={price?.estimateComputedAt} aria-label={estimateComputedAt.detailed}>{estimateComputedAt.visual}</time></p>}
            <p>{t('現在の時価での推定時間であり、保証時間ではありません。', 'Times are estimates at current rates and are not guaranteed.')}</p>
            {!designPreview && <p>{t('クレジット失効前にアプリ内表示とmacOS通知を最善努力で行います。通知の到達は保証されません。', 'We make a best-effort in-app and macOS notification before credit expires; delivery is not guaranteed.')}</p>}
            <p>{designPreview ? t('このプレビューから決済は開始しません。', 'This preview cannot start a payment.') : t('Commercial版はStripeの外部ブラウザで決済します。画面共有中は共有範囲をご確認ください。', 'Commercial checkout opens Stripe in your browser. Check your sharing scope before opening it during screen sharing.')}</p>
          </div>
        </details>}
      </section>

      {currentPricing && <section data-billing-section="boost" data-billing-truthful="edition">
        <h3 aria-level={3}>{t('Boost（クラウド処理）', 'Boost (cloud processing)')}</h3>
        <div className="pricing-plan-grid pricing-boost-grid">
          <article className="is-recommended" data-boost="ticket">
            <div><strong>{t('Boostチケット', 'Boost ticket')}</strong><small>{t('クラウド', 'Cloud')}</small></div>
            <p><b aria-label={formatJpy(currentPricing.boost.ticketPriceJpy, locale).accessible}>{formatJpy(currentPricing.boost.ticketPriceJpy, locale).visual}</b><span>{t(' / 枚（税込）', ' / ticket (tax included)')}</span></p>
            <ul>
              <li>{t(currentPricing.boost.hourEstimatePhrase, 'About one hour with simultaneous interpretation on (estimate)')}</li>
              <li>{t('{0}日有効 · 何枚でも同じ価格 · どのプランでも同じ価格', 'Valid for {0} days · same price for any quantity · same price on every plan', { 0: currentPricing.boost.validityDays })}</li>
            </ul>
          </article>
        </div>
        {designPreview && <div className="pricing-purchase" data-billing-purchase-kind="tickets" onFocusCapture={() => setPurchaseKind('tickets')}>
          <div className="pricing-purchase-row">
            <span>{t('枚数', 'Quantity')}</span>
            <div className="pricing-stepper">
              <button type="button" aria-label={t('1枚減らす', 'One fewer')} disabled={ticketQuantity <= TICKET_QUANTITY_RANGE.min} onClick={() => setTicketQuantity((q) => clampTicketQuantity(q - 1))}>−</button>
              <input type="number" inputMode="numeric" aria-label={t('枚数', 'Quantity')} min={TICKET_QUANTITY_RANGE.min} max={TICKET_QUANTITY_RANGE.max} value={ticketQuantity} onChange={(event) => setTicketQuantity(clampTicketQuantity(Number(event.currentTarget.value)))} />
              <button type="button" aria-label={t('1枚増やす', 'One more')} disabled={ticketQuantity >= TICKET_QUANTITY_RANGE.max} onClick={() => setTicketQuantity((q) => clampTicketQuantity(q + 1))}>+</button>
            </div>
          </div>
          {ticketDecision?.kind === 'ready' && <p className="pricing-summary" role="status">
            <strong>{t('合計 {0}（税込）', 'Total {0} (tax included)', { 0: formatJpy(ticketDecision.totalJpy, locale).visual })}</strong>
            {ticketDecision.creditSen !== null && <span>{t('残高に{0}分', 'Adds {0} to balance', { 0: formatJpy(ticketDecision.creditSen / 100, locale).visual })}</span>}
          </p>}
          {launchGate}
        </div>}
      </section>}

      {currentPricing && <section data-billing-section="tip" ref={tipSectionRef} tabIndex={-1}>
        <h3 aria-level={3}>{t('投げ銭', 'Tip jar')}</h3>
        <p className="pricing-tip-lead">{t('ご支援いただけると本当に嬉しいです。あなたの応援が励みになります。', 'Your support would mean a lot. It keeps this project going.')}</p>
        <ul className="pricing-tip-terms">
          <li>{t('500円から、1回きり。プランとは別で、残高にもなりません。', 'From ¥500, one time. Separate from plans; it does not add balance.')}</li>
          <li className="pricing-perk">{t('累計5万円以上で、開発者が1時間、何でも相談に乗ります。相談内容を書いて送ってください。後日ご連絡します。内容によっては乗れない・連絡しないこともあります。ご了承ください。', 'From ¥50,000 in total, the developer gives you an hour of consultation on anything. Send what you want to discuss; we reply later. Some topics we cannot take on, and we may not reply — thank you for understanding.')}</li>
        </ul>
        {designPreview && supportTerms[0] && <div className="pricing-purchase" data-billing-purchase-kind="support" onFocusCapture={() => setPurchaseKind('support')}>
          <div className="pricing-purchase-row">
            <label>{t('金額（円）', 'Amount (JPY)')}<input type="number" inputMode="numeric" min={supportTerms[0].minJpy} max={supportTerms[0].maxJpy} step={1} value={supportText} onChange={(event) => setSupportText(event.currentTarget.value)} /></label>
          </div>
          {supportDecision?.kind === 'ready' && <p className="pricing-summary" role="status">
            <strong>{t('合計 {0}（税込）', 'Total {0} (tax included)', { 0: formatJpy(supportDecision.totalJpy, locale).visual })}</strong>
            <span>{t('残高は増えません（対価としてお受けします）', 'Does not add balance (received as consideration)')}</span>
          </p>}
          {supportDecision?.kind === 'ready' && supportDecision.confirmation.kind === 'confirm_again' && <p className="pricing-hint" role="note">
            {t('{0}以上のため、お支払い画面で金額をもう一度確認します。', 'Because this is {0} or more, the payment page will ask you to confirm the amount again.', { 0: formatJpy(supportDecision.confirmation.thresholdJpy, locale).visual })}
          </p>}
          {supportDecision?.kind === 'invalid' && <p className="pricing-error" role="alert">
            {supportDecision.reason === 'not_integer' ? t('1円単位で入力してください。', 'Enter whole yen.')
              : supportDecision.reason === 'below_min' ? t('{0}以上を入力してください。', 'Enter at least {0}.', { 0: formatJpy(supportTerms[0]?.minJpy ?? 500, locale).visual })
              : supportDecision.reason === 'above_max' ? t('{0}以下を入力してください。', 'Enter at most {0}.', { 0: formatJpy(supportTerms[0]?.maxJpy ?? 0, locale).visual })
              : t('この商品は現在選べません。', 'This item is not available right now.')}
          </p>}
          {launchGate}
        </div>}
      </section>}

      {showPurchaseStatus && <section data-billing-section="purchase-status">
        <h3 aria-level={3}>{t('購入状況', 'Purchase status')}</h3>
        <div role="status" aria-label={t('購入状況', 'Purchase status')} aria-live="polite" aria-atomic="true">
          {announcement ?? <><strong>{purchaseStatus.title}</strong><span> {purchaseStatus.detail}</span></>}
        </div>
        {state.serverPurchase === 'checkout_ready' && <button
          type="button"
          disabled={reopening}
          onClick={(event) => {
            if (event.detail > 1) return
            void handleReopen()
          }}
        >{t('決済画面をもう一度開く', 'Reopen checkout')}</button>}
      </section>}

      <details className="billing-secondary-details">
        <summary>{t('利用状況と購入条件', 'Usage and purchase details')}</summary>
        <div className="billing-secondary-grid">
          <section data-billing-section="balance" data-billing-truthful="edition">
            <h3 aria-level={3}>{t('残高', 'Balance')}</h3>
            {formattedMoney && balance ? (
              <>
                {balance.pending && <p className="billing-balance-label">{balance.availableLabel}</p>}
                <p aria-label={formattedMoney.accessible}>{formattedMoney.visual}</p>
                {balance.pending && <div data-billing-pending className="billing-pending">
                  <p className="billing-balance-label">{balance.pending.label}</p>
                  <p aria-label={balance.pending.accessible}>{balance.pending.visual}</p>
                  <p className="billing-pending-note">{balance.pending.note}</p>
                </div>}
                {money?.kind === 'personal_direct_billing' && <p>{money.providerBillingLabel}</p>}
                {confirmedAt && <p>{t('最終確認', 'Last confirmed')}: <time dateTime={money?.kind === 'commercial_balance' && money.freshness.kind !== 'unavailable' ? money.freshness.computedAt : undefined}>{confirmedAt.visual}</time></p>}
              </>
            ) : <p>{t('現在の残高は確認できません。', 'Current balance is unavailable.')}</p>}
          </section>

          <section data-billing-section="lane" data-billing-truthful="edition">
            <h3 aria-level={3}>{t('利用できる時間の目安', 'Estimated available time')}</h3>
            <p>{currentLaneLabel}</p>
            {modeRows && <ul aria-label={t('モード別の推定利用時間', 'Estimated time by mode')}>
              <li>{t('文字起こし・議事録', 'Transcription & minutes')} {modeEstimate(modeRows.listen)}</li>
              <li>{t('逐次通訳', 'Consecutive interpretation')} {modeEstimate(modeRows.consecutive)}</li>
              <li>{t('同時通訳', 'Simultaneous interpretation')} {modeEstimate(modeRows.simul)}</li>
            </ul>}
            {runway ? <details className="billing-runtime-details" data-runway-reservation="confirmed">
              <summary>{t('この会議の処理条件', 'Processing terms for this meeting')}</summary>
              <p>{t("音声の予約範囲 {0}秒 / {1}秒ごとに更新 / 同時応答 {2}件（料金表 {3}）", "Audio reservation {0}s / refreshed every {1}s / {2} concurrent responses (rate card {3})", { 0: runway.inputWindowSeconds, 1: runway.refillIntervalSeconds, 2: runway.responseHolds, 3: runway.rateCardVersion })}</p>
            </details> : <p data-runway-reservation="unavailable">{t('処理条件は会議開始時に確認します。', 'Processing terms are confirmed when the meeting starts.')}</p>}
          </section>

          <section data-billing-section="legal" data-billing-truthful="edition">
            <h3 aria-level={3}>{t('購入前の確認', 'Before purchase')}</h3>
            <p>{t('購入前に金額と最新の利用条件を確認してください。', 'Review the amount and latest terms before purchasing.')}</p>
            <ul>
              {legalDocuments.map((document) => (
                <li key={document.kind}>
                  <button
                    type="button"
                    onClick={() => void handleLegal(document.kind, document.version)}
                  >
                    {{
                      commercial_transactions: t('特定商取引法に基づく表記', 'Commercial transactions disclosure'),
                      terms: t('利用規約', 'Terms of service'),
                      privacy: t('プライバシーポリシー', 'Privacy policy'),
                      refund_policy: t('返金ポリシー', 'Refund policy')
                    }[document.kind]}（{document.version}）
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section data-billing-section="support">
            <h3 aria-level={3}>{t('サポート', 'Support')}</h3>
            <p>{t('反映を確認できない場合は、重複購入せず再確認してください。', 'If an update is missing, avoid purchasing twice and check again.')}</p>
            <button type="button" onClick={onRecheck}>{t('もう一度確認', 'Check again')}</button>
          </section>
        </div>
      </details>
    </aside>
  )
}
