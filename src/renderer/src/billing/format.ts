import type {
  BillingMode,
  MoneySnapshot,
  PurchaseActionPresentation,
  WarnLevel
} from './types'
import type { SpeakState } from '@shared/types'

export interface FormattedMoney {
  visual: string
  accessible: string
  applicable: boolean
}

export interface FormattedInstant {
  visual: string
  detailed: string
}

export interface QuotaBadgePresentation {
  label: string
  accessibleName: string
  tone: 'neutral' | 'healthy' | 'warning' | 'danger'
}

export function billingModeForSpeakPhase(
  phase: SpeakState['phase']
): 'listen' | 'consecutive' | 'simul' {
  if (phase === 'live') return 'simul'
  if (phase === 'recording' || phase === 'translating' || phase === 'speaking') {
    return 'consecutive'
  }
  return 'listen'
}

export function quotaBadgePresentation(
  edition: 'personal' | 'commercial',
  snapshot: MoneySnapshot | null,
  mode: BillingMode,
  exhausted: boolean,
  locale = 'ja-JP'
): QuotaBadgePresentation {
  const english = locale.toLowerCase().startsWith('en')
  if (edition === 'personal') return {
    label: english ? 'Plans & usage' : '料金と利用状況',
    accessibleName: english ? 'Plans and usage' : '料金と利用状況',
    tone: 'neutral'
  }
  if (exhausted) return {
    label: english ? 'Top up' : 'チャージ',
    accessibleName: english ? 'Allowance exhausted. Meeting continues on-device. Open plans and usage.' : '残高不足。会議はローカル処理で継続中。料金と利用状況を開く',
    tone: 'danger'
  }
  if (!snapshot || snapshot.kind !== 'commercial_balance') return {
    label: english ? 'Checking usage' : '利用状況を確認中',
    accessibleName: english ? 'Checking usage' : '利用状況を確認中',
    tone: 'neutral'
  }
  const seconds = snapshot.estimatedSecondsByMode[mode]
  const remaining = seconds < 60
    ? english ? 'under 1 min' : '1分未満'
    : english ? `about ${Math.floor(seconds / 60)} min` : `約${Math.floor(seconds / 60)}分`
  const warning = snapshot.warnLevelByMode[mode]
  const stale = snapshot.freshness.kind !== 'fresh'
  const label = warning === 10 || warning === 5
    ? english ? `Top up · ${remaining} left` : `チャージ 残り${remaining}`
    : english ? `${remaining} left${stale ? ' · updating' : ''}` : `残り${remaining}${stale ? '・更新待ち' : ''}`
  return {
    label,
    accessibleName: english
      ? `Plans and usage, ${remaining} remaining at current rates${warning ? '. Allowance is running low' : ''}${stale ? '. Updating' : ''}`
      : `料金と利用状況、現在の時価で残り${remaining}${warning ? '。残高が少なくなっています' : ''}${stale ? '。更新待ち' : ''}`,
    tone: warning === 10 || warning === 5 || warning === 20 ? 'warning' : 'healthy'
  }
}

const RFC3339_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u

function currency(amountJpy: number, locale: string, display: 'narrowSymbol' | 'name'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'JPY',
    currencyDisplay: display,
    maximumFractionDigits: 0
  }).format(amountJpy)
}

export function formatJpy(amountJpy: number, locale: string): { visual: string; accessible: string } {
  if (!Number.isSafeInteger(amountJpy) || amountJpy < 0) throw new RangeError('invalid_amount')
  return {
    visual: currency(amountJpy, locale, 'narrowSymbol'),
    accessible: currency(amountJpy, locale, 'name')
  }
}

export function formatMoneySnapshot(snapshot: MoneySnapshot, locale: string): FormattedMoney {
  if (snapshot.kind === 'personal_direct_billing') {
    return { visual: '対象外', accessible: '残高は対象外です', applicable: false }
  }
  return {
    visual: currency(snapshot.balanceJpy, locale, 'narrowSymbol'),
    accessible: currency(snapshot.balanceJpy, locale, 'name'),
    applicable: true
  }
}

export interface PendingHoldPresentation {
  label: string
  /** Upper bound in whole yen (ceil): a hold is never shown smaller than what could settle. */
  visual: string
  accessible: string
  /** One sentence: settles at meeting end, never charged above actual usage. */
  note: string
}

export interface BalancePresentation {
  availableLabel: string
  /** Available credit: settled charges are already deducted, open holds excluded. */
  available: FormattedMoney
  /** Open holds (`held_sen`). null when there is nothing pending or the edition has no balance. */
  pending: PendingHoldPresentation | null
}

/**
 * S38-10: the one selector that projects a money snapshot into "available" and "pending" for the
 * balance surface. `held_sen` is money the customer may get back; it is never shown as spent.
 */
export function balancePresentation(
  snapshot: MoneySnapshot,
  locale: string,
  language: 'ja' | 'en'
): BalancePresentation {
  const t = (ja: string, en: string): string => (language === 'en' ? en : ja)
  const available = formatMoneySnapshot(snapshot, locale)
  const heldSen = snapshot.kind === 'commercial_balance' ? snapshot.heldSen : 0
  if (!Number.isSafeInteger(heldSen) || heldSen <= 0) {
    return { availableLabel: t('利用できる残高', 'Available balance'), available, pending: null }
  }
  const bound = formatJpy(Math.ceil(heldSen / 100), locale)
  return {
    availableLabel: t('利用できる残高', 'Available balance'),
    available,
    pending: {
      label: t('保留中', 'Pending'),
      visual: t(`最大${bound.visual}`, `up to ${bound.visual}`),
      accessible: t(`保留中は最大${bound.accessible}`, `Pending, up to ${bound.accessible}`),
      note: t(
        '会議終了時に実際の利用分だけ確定します。実際の利用を超えて請求されることはありません。',
        'Settles for actual usage only when the meeting ends. You are never charged more than you used.'
      )
    }
  }
}

export function warningForMode(snapshot: MoneySnapshot, mode: BillingMode): WarnLevel {
  return snapshot.kind === 'commercial_balance' ? snapshot.warnLevelByMode[mode] : null
}

export function formatInstant(
  value: string,
  locale: string,
  timeZone?: string
): FormattedInstant | null {
  if (!RFC3339_INSTANT.test(value)) return null
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return null
  try {
    return {
      visual: new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'medium',
        timeZone
      }).format(instant),
      detailed: new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZone,
        timeZoneName: 'short'
      }).format(instant)
    }
  } catch {
    return null
  }
}

export function createCommercialPurchaseAction(
  amountJpy: number,
  locale: string
): Extract<PurchaseActionPresentation, { kind: 'commercial_checkout' }> {
  if (!Number.isSafeInteger(amountJpy) || amountJpy < 0) throw new RangeError('invalid_amount')
  const { visual: visualAmount, accessible: accessibleAmount } = formatJpy(amountJpy, locale)
  const english = locale.toLowerCase().startsWith('en')
  return {
    kind: 'commercial_checkout',
    visualAmount,
    accessibleAmount,
    visibleLabel: english ? `Top up ${visualAmount} — Open Stripe` : `${visualAmount}チャージ — Stripeを開く`,
    accessibleDescription: english
      ? 'Opens Stripe in your browser. Your meeting continues.'
      : 'Stripeの外部ブラウザを開きます。会議はこのまま続きます'
  }
}

export function createPersonalPurchaseAction(locale = 'ja-JP'): Extract<
  PurchaseActionPresentation,
  { kind: 'personal_billing_explanation' }
> {
  const english = locale.toLowerCase().startsWith('en')
  return {
    kind: 'personal_billing_explanation',
    visibleLabel: english ? 'Review Personal billing' : 'Personal版の請求方法を確認',
    accessibleDescription: english
      ? 'No top-up is purchased inside this app.'
      : '自動通訳くん内のチャージは実行されません'
  }
}
