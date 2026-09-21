import type { PricingModelView } from '@shared/billing/pricingModel'
/**
 * Owner 2026-09-13 (beta simplification): three doors, three sheets. The Boost sheet is AccountBillingSurface;
 * these two are the small ones — the tip jar (from the nudge and Settings) and the "パワーアップ" coming-soon card
 * (from the sidebar foot and Settings). Personal and Commercial share them; the launch gate is the only action.
 */
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { formatJpy } from './format'
import { decidePurchaseDraft } from '@shared/billing/purchaseDraft'
import { CURRENT_COMMERCIAL_PRICING_PREVIEW } from '@shared/commercialPricingPreview'

export const TIP_JAR_MIN_JPY = 300
export const TIP_JAR_PRESETS_JPY = [300, 500, 1000] as const
export const TIP_MESSAGE_MAX = 200

function useSheetChrome(onClose: () => void): { ref: React.RefObject<HTMLElement | null>; onKeyDown: (event: KeyboardEvent) => void } {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return { ref, onKeyDown: (event) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } } }
}

export function TipJarSheet({ onClose, locale }: { onClose: () => void; locale: string }): React.JSX.Element {
  const t = useUiLanguage().text
  const titleId = useId()
  const { ref, onKeyDown } = useSheetChrome(onClose)
  const [text, setText] = useState('550')
  const [message, setMessage] = useState('')
  const pricing = CURRENT_COMMERCIAL_PRICING_PREVIEW
  const term = pricing?.support.terms.find((item) => item.cadence === 'one_time') ?? null
  const minJpy = Math.max(term?.minJpy ?? TIP_JAR_MIN_JPY, TIP_JAR_MIN_JPY)
  const amount = text.trim() === '' ? Number.NaN : Number(text)
  const decision = pricing && term ? decidePurchaseDraft({ kind: 'support', amountJpy: amount, cadence: 'one_time' }, {
    ticketPriceJpy: pricing.boost.ticketPriceJpy, ticketCreditSen: pricing.boost.creditSen, topUp: null, topUpHighAmountJpy: null,
    support: [{ ...term, minJpy }], supportHighAmountJpy: pricing.support.highAmountDoubleConfirmationJpy
  }) : null
  return (
    <div className="billing-sheet-backdrop is-decision" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <aside ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="small-sheet" data-small-sheet="tip" onKeyDown={onKeyDown}>
        <button type="button" className="small-sheet-close" aria-label={t('閉じる', 'Close')} onClick={onClose}>×</button>
        <h2 id={titleId}>{t('投げ銭', 'Tip jar')}</h2>
        <p className="small-sheet-lead">{t('コーヒー一杯、ごちそうさまです。', 'A coffee. Thank you.')}</p>
        <div className="small-sheet-presets" role="group" aria-label={t('金額', 'Amount')}>
          {TIP_JAR_PRESETS_JPY.map((preset) => (
            <button key={preset} type="button" aria-pressed={amount === preset} onClick={() => setText(String(preset))}>{formatJpy(preset, locale).visual}</button>
          ))}
          <label>{t('他', 'Other')}<input type="number" inputMode="numeric" min={minJpy} step={1} value={text} aria-label={t('金額（円）', 'Amount (JPY)')} onChange={(event) => setText(event.currentTarget.value)} /></label>
        </div>
        <label className="small-sheet-message">{t('ひとこと（任意）', 'A note (optional)')}
          <textarea rows={2} maxLength={TIP_MESSAGE_MAX} value={message} placeholder={t('いつも助かっています', 'Thanks for the help')} onChange={(event) => setMessage(event.currentTarget.value)} />
        </label>
        {decision?.kind === 'ready' && <button className="billing-primary-action" type="button" disabled aria-disabled="true">{t('{0}を投げる（正式提供の開始後に）', 'Tip {0} (opens at launch)', { 0: formatJpy(decision.totalJpy, locale).visual })}</button>}
        {decision?.kind === 'invalid' && <p className="pricing-error" role="alert">{decision.reason === 'below_min'
          ? t('{0}以上を入力してください。', 'Enter at least {0}.', { 0: formatJpy(minJpy, locale).visual })
          : decision.reason === 'not_integer' ? t('1円単位で入力してください。', 'Enter whole yen.') : t('この金額は選べません。', 'This amount is not available.')}</p>}
        <p className="small-sheet-foot">{t('残高にはなりません。累計5万円以上で、開発者が1時間、何でも相談に乗ります。相談内容を書いて送ってください。後日ご連絡します。内容によっては乗れない・連絡しないこともあります。ご了承ください。', 'Tips do not add balance. From ¥50,000 in total, the developer gives you an hour of consultation on anything. Send what you want to discuss; we reply later. Some topics we cannot take on, and we may not reply — thank you for understanding.')}</p>
      </aside>
    </div>
  )
}

export function PowerUpSheet({ onClose, onCorporateInquiry, locale }: { onClose: () => void; onCorporateInquiry?: () => void; locale: string }): React.JSX.Element {
  const t = useUiLanguage().text
  const titleId = useId()
  const { ref, onKeyDown } = useSheetChrome(onClose)
  const priceJpy = CURRENT_COMMERCIAL_PRICING_PREVIEW?.monthlyPlan?.priceJpy ?? null
  return (
    <div className="billing-sheet-backdrop is-decision" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <aside ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="small-sheet" data-small-sheet="power-up" onKeyDown={onKeyDown}>
        <button type="button" className="small-sheet-close" aria-label={t('閉じる', 'Close')} onClick={onClose}>×</button>
        <h2 id={titleId}>{t('パワーアップ', 'Power up')}</h2>
        {priceJpy !== null && <p className="small-sheet-price"><b aria-label={formatJpy(priceJpy, locale).accessible}>{formatJpy(priceJpy, locale).visual}</b><span>{t(' / 月（税込）', ' / month (tax included)')}</span></p>}
        <ul className="small-sheet-lines">
          <li>{t('使用時間が無制限になります。', 'Unlimited usage time.')}</li>
          <li>{t('おねだりが出なくなります。', 'The tip asks stop.')}</li>
          <li>{t('議事録スタジオが使えます: 議事録の確定とカレンダー連携、関係先の用語集。会うほど良くなります。', 'Minutes studio: confirm minutes into your calendar and keep relationship glossaries. Gets better with every meeting.')}</li>
          <li>{t('追加機能（近日追加予定）が使えるようになります。', 'Extra features (coming soon) as they land.')}</li>
        </ul>
        <button className="billing-primary-action" type="button" disabled aria-disabled="true">{t('月額プランをはじめる（正式提供の開始後に）', 'Start monthly (opens at launch)')}</button>
        <p className="small-sheet-foot">{t('いつでもやめられます。', 'Cancel any time.')}</p>
        {onCorporateInquiry && <p className="small-sheet-foot small-sheet-row"><span>{t('法人でのご利用は', 'For organizations')}</span><button type="button" className="link" onClick={onCorporateInquiry}>{t('お問い合わせ', 'Contact us')}</button></p>}
      </aside>
    </div>
  )
}

export function PlanSheet({ plan, locale, onClose }: {
  plan: Extract<PricingModelView['doorB'], { kind: 'plans' }>; locale: string; onClose: () => void
}): React.JSX.Element {
  const t = useUiLanguage().text
  const titleId = useId()
  const { ref, onKeyDown } = useSheetChrome(onClose)
  const [selected, setSelected] = useState(plan.selected)
  const number = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 })
  return <div className="billing-sheet-backdrop is-decision" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <aside ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="small-sheet" data-small-sheet="plan" dir={locale.startsWith('ar') ? 'rtl' : 'ltr'} onKeyDown={(event) => {
        onKeyDown(event)
        if (event.key !== 'Tab') return
        const controls = Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:checked') ?? [])
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }}>
      <button type="button" className="small-sheet-close" aria-label={t('閉じる', 'Close')} onClick={onClose}>×</button>
      <h2 id={titleId}>{t('プラン', 'Plans')}</h2>
      <div className="pricing-bundles" role="radiogroup" aria-labelledby={titleId}>
        {plan.rows.map(row => <label className="pricing-bundle small-sheet-plan" key={row.tier}>
          <input type="radio" name={titleId} value={row.tier} checked={selected === row.tier} onChange={() => setSelected(row.tier)} />
          <span className="small-sheet-plan-content">
            <span className="small-sheet-row"><span className="pricing-bundle-name">{t(...row.name)}</span><span>{t('{0}/月', '{0}/month', { 0: formatJpy(row.priceJpy, locale).visual })}</span></span>
            <span className="small-sheet-foot">{row.localHours !== null
              ? t('端末内 月{0}時間まで', 'On-device up to {0} h/month', { 0: number(row.localHours) })
              : row.boostHours < 1
                ? t('端末内 無制限・同時通訳 約{0}分/月', 'On-device unlimited · Interpretation ~{0} min/month', { 0: Math.round(row.boostHours * 60) })
                : t('端末内 無制限・同時通訳 約{0}時間/月', 'On-device unlimited · Interpretation ~{0} h/month', { 0: number(row.boostHours) })}</span>
          </span>
        </label>)}
      </div>
      {/* Server plan products are undefined (T143); never send this display selection to checkout. */}
      <button type="button" className="billing-primary-action" disabled aria-disabled="true">{t('プランを選択', 'Select plan')}</button>
    </aside>
  </div>
}
