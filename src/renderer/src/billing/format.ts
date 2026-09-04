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
