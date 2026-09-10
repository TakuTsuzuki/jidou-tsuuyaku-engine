import { uiText, resolveUiLanguage } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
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
  const t = uiText.bind(null, resolveUiLanguage('system', locale))
  if (edition === 'personal') return {
    label: t('料金と利用状況', 'Plans & usage'),
    accessibleName: t('料金と利用状況', 'Plans and usage'),
    tone: 'neutral'
  }
  if (exhausted) return {
    label: t('チャージ', 'Top up'),
    accessibleName: t('残高不足。会議はローカル処理で継続中。料金と利用状況を開く', 'Allowance exhausted. Meeting continues on-device. Open plans and usage.'),
    tone: 'danger'
  }
  if (!snapshot || snapshot.kind !== 'commercial_balance') return {
    label: t('利用状況を確認中', 'Checking usage'),
    accessibleName: t('利用状況を確認中', 'Checking usage'),
    tone: 'neutral'
  }
  const seconds = snapshot.estimatedSecondsByMode[mode]
  const remaining = seconds < 60
    ? t('1分未満', 'under 1 min')
    : t("約{0}分", "about {0} min", { 0: Math.floor(seconds / 60) })
  const warning = snapshot.warnLevelByMode[mode]
  const stale = snapshot.freshness.kind !== 'fresh'
  const label = warning === 10 || warning === 5
    ? t("チャージ 残り{0}", "Top up · {0} left", { 0: remaining })
    : t("残り{0}{1}", "{0} left{1}", { 0: remaining, 1: stale ? t('・更新待ち', ' · updating') : '' })
  return {
    label,
    accessibleName: t("料金と利用状況、現在の時価で残り{0}{1}{2}", "Plans and usage, {0} remaining at current rates{1}{2}", { 0: remaining, 1: warning ? t('。残高が少なくなっています', '. Allowance is running low') : '', 2: stale ? t('。更新待ち', '. Updating') : '' }),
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
    return { visual: uiText(resolveUiLanguage('system', locale), '対象外', 'Not applicable'), accessible: uiText(resolveUiLanguage('system', locale), '残高は対象外です', 'Balance does not apply'), applicable: false }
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
  language: UiLanguage
): BalancePresentation {
  const t = uiText.bind(null, language)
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
      visual: t("最大{0}", "up to {0}", { 0: bound.visual }),
      accessible: t("保留中は最大{0}", "Pending, up to {0}", { 0: bound.accessible }),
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
  const t = uiText.bind(null, resolveUiLanguage('system', locale))
  return {
    kind: 'commercial_checkout',
    visualAmount,
    accessibleAmount,
    visibleLabel: t("{0}チャージ — Stripeを開く", "Top up {0} — Open Stripe", { 0: visualAmount }),
    accessibleDescription: t('Stripeの外部ブラウザを開きます。会議はこのまま続きます', 'Opens Stripe in your browser. Your meeting continues.')
  }
}

export function createPersonalPurchaseAction(locale = 'ja-JP'): Extract<
  PurchaseActionPresentation,
  { kind: 'personal_billing_explanation' }
> {
  const t = uiText.bind(null, resolveUiLanguage('system', locale))
  return {
    kind: 'personal_billing_explanation',
    visibleLabel: t('Personal版の請求方法を確認', 'Review Personal billing'),
    accessibleDescription: t('自動通訳くん内のチャージは実行されません', 'No top-up is purchased inside this app.')
  }
}
