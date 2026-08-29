import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'

import { formatInstant, formatJpy, formatMoneySnapshot } from './format'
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

export interface AccountBillingSurfaceProps {
  state: BillingState
  money: MoneySnapshot | null
  price: PriceSnapshot | null
  purchaseAction: PurchaseActionPresentation | null
  locale: string
  timeZone?: string
  currentLaneLabel: string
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

function statusCopy(state: BillingState): StatusCopy {
  if (state.watcher === 'delayed') return STATUS_COPY.delayed
  if (state.watcher === 'monitoring_paused') return STATUS_COPY.paused
  if (state.watcher === 'transport_error') return STATUS_COPY.offline
  if (state.purchaseUi.kind === 'loading_snapshot') return STATUS_COPY.loading
  if (state.purchaseUi.kind === 'snapshot_unavailable') return STATUS_COPY.empty
  if (state.serverPurchase === 'credited') return STATUS_COPY.credited
  if (state.serverPurchase === 'expired') return STATUS_COPY.expired
  if (state.serverPurchase === 'needs_review') return STATUS_COPY.review
  if (state.serverPurchase === 'payment_processing') return STATUS_COPY.processing
  if (state.serverPurchase === 'checkout_ready' || state.purchaseUi.kind === 'checkout_open') {
    return STATUS_COPY.checkout
  }
  return STATUS_COPY.idle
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
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((element) => element.getAttribute('aria-hidden') !== 'true')
}

export function AccountBillingSurface({
  state,
  money,
  price,
  purchaseAction,
  locale,
  timeZone,
  currentLaneLabel,
  runway,
  onPurchaseAction,
  onEditionResult,
  onReopenCheckout,
  onRecheck,
  onRetrySnapshot,
  legalDocuments = [],
  onOpenLegalDocument,
  onClose,
  returnFocusRef
}: AccountBillingSurfaceProps): React.JSX.Element {
  const titleId = useId()
  const dialogRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [announcement, setAnnouncement] = useState<string | null>(null)
  const [reopening, setReopening] = useState(false)
  const reopenFlightRef = useRef(false)
  const reopenBlockedUntilRef = useRef(0)
  const purchaseStatus = statusCopy(state)
  const formattedMoney = money ? formatMoneySnapshot(money, locale) : null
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
    if (event.shiftKey && document.activeElement === first) {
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
        setAnnouncement(PERSONAL_UNSUPPORTED_NOTICE)
      } else if (result.kind === 'temporarily_unavailable') {
        setAnnouncement('現在、決済画面を開けません。少し待ってからもう一度お試しください。')
      } else if (result.kind === 'consent_required') {
        setAnnouncement('購入前に最新の文書への同意が必要です。')
      } else if (result.kind === 'catalog_changed') {
        setAnnouncement('料金情報が更新されました。内容を確認してからもう一度お試しください。')
      }
    } catch {
      setAnnouncement('決済画面を開けませんでした。会議はそのまま続行できます。')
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
        setAnnouncement('決済画面を再表示できませんでした。状態を再確認してください。')
      }
    } catch {
      setAnnouncement('決済画面を再表示できませんでした。状態を再確認してください。')
    } finally {
      reopenFlightRef.current = false
      setReopening(false)
    }
  }

  async function handleLegal(kind: ConsentDocument['kind'], version: string): Promise<void> {
    const opened = await onOpenLegalDocument?.(kind, version)
    if (opened !== true) setAnnouncement('この文書を開けませんでした。時間をおいてもう一度お試しください。')
  }

  const modeEstimate = (seconds: number): string => seconds < 60 ? '1分未満' : `約${Math.floor(seconds / 60)}分`
  const modeRows = money?.kind === 'commercial_balance'
    ? money.estimatedSecondsByMode
    : price?.estimatedSecondsByMode
  const amount = price ? formatJpy(price.amountJpy, locale) : null
  const credit = price ? formatJpy(price.creditSen / 100, locale) : null
  const estimateComputedAt = price ? formatInstant(price.estimateComputedAt, locale, timeZone) : null

  const accessibleActionLabel = purchaseAction?.kind === 'commercial_checkout'
    ? `${purchaseAction.accessibleAmount}をチャージ。${purchaseAction.accessibleDescription}`
    : purchaseAction
      ? `${purchaseAction.visibleLabel}。${purchaseAction.accessibleDescription}`
      : undefined

  return (
    <aside
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={state.purchaseUi.kind === 'loading_snapshot'}
      data-billing-shared-root="account"
      data-billing-state={billingStateName(state)}
      dir={directionFor(locale)}
      onKeyDown={handleKeyDown}
    >
      <h2 id={titleId} ref={headingRef} tabIndex={-1} aria-level={2}>料金と利用状況</h2>
      <button type="button" onClick={onClose} aria-label="料金と利用状況を閉じる">閉じる</button>

      <section data-billing-section="summary">
        <h3 aria-level={3}>会議中のご案内</h3>
        <p>この画面を開いている間も、文字起こしと議事録はそのまま続きます。</p>
        <p>文字起こし: 継続 / 議事録: 継続 / 同時通訳: 自動再開しません</p>
      </section>

      <section data-billing-section="balance" data-billing-truthful="edition">
        <h3 aria-level={3}>残高</h3>
        {formattedMoney ? (
          <>
            <p aria-label={formattedMoney.accessible}>{formattedMoney.visual}</p>
            {money?.kind === 'personal_direct_billing' && <p>{money.providerBillingLabel}</p>}
            {confirmedAt && <p>最終確認: <time dateTime={money?.kind === 'commercial_balance' && money.freshness.kind !== 'unavailable' ? money.freshness.computedAt : undefined}>{confirmedAt.visual}</time></p>}
          </>
        ) : <p>現在の残高は確認できません。</p>}
      </section>

      <section data-billing-section="lane">
        <h3 aria-level={3}>現在の利用状況</h3>
        <p>{currentLaneLabel}</p>
        {modeRows && <ul aria-label="モード別の推定利用時間">
          <li>Listen {modeEstimate(modeRows.listen)}</li>
          <li>逐次通訳 {modeEstimate(modeRows.consecutive)}</li>
          <li>同時通訳 {modeEstimate(modeRows.simul)}</li>
        </ul>}
        {runway ? <p data-runway-reservation="confirmed">
          予約枠: 入力{runway.inputWindowSeconds}秒 / {runway.refillIntervalSeconds}秒ごとに補充 / 応答枠{runway.responseHolds}件
          （料金表 {runway.rateCardVersion}）
        </p> : <p data-runway-reservation="unavailable">現在の会議の予約枠は未確認です。</p>}
      </section>

      <section data-billing-section="price" data-billing-truthful="edition">
        <h3 aria-level={3}>料金と購入</h3>
        {price?.kind === 'commercial_pack' && <>
          <p>招待制の有料クローズドβ / 日本国内の個人向け / 日本円 / 1回前払い / 定期購入・自動チャージなし</p>
          <p>無料体験やプロモーションではなく、招待された利用者本人が¥1,000のクレジットを購入する経路です。</p>
        </>}
        {purchaseAction?.kind === 'personal_billing_explanation' && <p>{PERSONAL_REFERENCE_NOTICE}</p>}
        {price && <>
          <p aria-label={`価格 ${amount!.accessible}`}>{amount!.visual}（{price.taxTreatment === 'tax_included' ? '税込' : price.taxTreatment === 'tax_exempt' ? '非課税' : '税別'}）</p>
          <p aria-label={`クレジット ${credit!.accessible}`}>{credit!.visual}分のクレジット / チャージ日から180日で失効 / 1回購入・自動更新なし</p>
          {estimateComputedAt && <p>見積計算: <time dateTime={price.estimateComputedAt} aria-label={estimateComputedAt.detailed}>{estimateComputedAt.visual}</time></p>}
          <p>現在の時価での推定時間であり、保証時間ではありません。</p>
          <p>クレジット失効の14日前と3日前に、アプリ起動時のアプリ内表示とmacOS通知を最善努力で行います。通知の到達は保証されません。</p>
          <p>Commercial版はStripeの外部ブラウザで決済します。画面共有中は共有範囲をご確認ください。</p>
        </>}
        <p>購入画面を開いても会議、文字起こしと議事録、利用可能なローカル処理はこのまま続きます。</p>
        {purchaseAction?.kind === 'personal_billing_explanation' && <p>{PERSONAL_REFERENCE_NOTICE}</p>}
        {purchaseAction && <button type="button" aria-label={accessibleActionLabel} onClick={() => void handlePurchaseAction()}>
          {purchaseAction.visibleLabel}
        </button>}
        {state.purchaseUi.kind === 'snapshot_unavailable' &&
          <button type="button" onClick={onRetrySnapshot}>料金情報をもう一度取得</button>}
      </section>

      <section data-billing-section="legal">
        <h3 aria-level={3}>購入前の確認</h3>
        <p>購入前に、表示される金額と最新の利用条件を確認してください。</p>
        <ul>
          {legalDocuments.map((document) => (
            <li key={document.kind}>
              <button
                type="button"
                onClick={() => void handleLegal(document.kind, document.version)}
              >
                {{
                  commercial_transactions: '特定商取引法に基づく表記',
                  terms: '利用規約',
                  privacy: 'プライバシーポリシー',
                  refund_policy: '返金ポリシー'
                }[document.kind]}（{document.version}）
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section data-billing-section="purchase-status">
        <h3 aria-level={3}>購入状況</h3>
        <div role="status" aria-label="購入状況" aria-live="polite" aria-atomic="true">
          {announcement ?? <><strong>{purchaseStatus.title}</strong><span> {purchaseStatus.detail}</span></>}
        </div>
        {state.serverPurchase === 'checkout_ready' && <button
          type="button"
          disabled={reopening}
          onClick={(event) => {
            if (event.detail > 1) return
            void handleReopen()
          }}
        >決済画面をもう一度開く</button>}
      </section>

      <section data-billing-section="support">
        <h3 aria-level={3}>サポート</h3>
        <p>反映が続けて確認できない場合は、重複購入を避けてから再確認してください。</p>
        <p>アカウント設定のサポート欄から24時間bot受付・チケット作成・状態確認を利用できます。有人対応は日本の平日10:00–18:00、重大事象の初動目標は24時間以内です。</p>
        <p>botは返金、クレジット、アカウントの変更を行いません。</p>
        <button type="button" onClick={onRecheck}>もう一度確認</button>
      </section>
    </aside>
  )
}
