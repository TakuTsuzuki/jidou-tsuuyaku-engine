/** Renderer-safe dedicated billing facts. micro values are usage tokens, never AI tokens or yen. */
export type BillingSource = 'monthly' | 'prepaid'
export const RELAY_STOP_REASONS = ['monthly_tokens_exhausted', 'monthly_uses_exhausted', 'prepaid_insufficient',
  'no_active_subscription', 'payment_issue', 'daily_audio_limit', 'session_audio_limit', 'account_not_found',
  'relay_disabled', 'billing_rate_mismatch', 'quota_exhausted'] as const
export type RelayStopReason = (typeof RELAY_STOP_REASONS)[number]
export function relayStopReason(value: unknown): RelayStopReason | undefined {
  return typeof value === 'string' && (RELAY_STOP_REASONS as readonly string[]).includes(value) ? value as RelayStopReason : undefined
}
export function relayStopCopy(reason: RelayStopReason): string {
  switch (reason) {
    case 'monthly_tokens_exhausted': return '月額のトークン上限に達しました。'
    case 'monthly_uses_exhausted': return '月額の回数上限に達しました。'
    case 'prepaid_insufficient': return '追加トークンが不足しています。追加購入をご確認ください。'
    case 'no_active_subscription': return '有効な月額契約がありません。'
    case 'payment_issue': return '月額のお支払い状況を確認してください。'
    case 'daily_audio_limit': return '本日のクラウド音声処理の上限に達しました。'
    case 'session_audio_limit': return 'この操作のクラウド音声処理の上限に達しました。'
    case 'account_not_found': return '課金アカウントを確認してください。'
    case 'relay_disabled': return 'クラウド音声処理は現在停止しています。'
    case 'billing_rate_mismatch': return 'クラウドの処理条件を確認できません。'
    default: return 'クラウド利用枠を使い切りました。'
  }
}
export interface BillingBalance {
  unit: 'token'; scale: 10000; as_of: string
  monthly: {
    month: string; tokens_limit_micro: number; tokens_used_micro: number; tokens_held_micro: number
    uses_limit: number; uses_used: number; resets_at: string; paid_through: string | null
    status: 'active' | 'exhausted_tokens' | 'exhausted_uses' | 'no_subscription' | 'payment_issue'
  }
  prepaid: { available_micro: number; held_micro: number; grants: Array<{ source_id: string; remaining_micro: number; held_micro: number; expires_at: string }> }
  rate: { version: string; features: Record<string, { unit: string; micro_per_unit: number; quantity_scale: number }> }
}
export type BillingProduct = {
  sku: string; amount_jpy: number; tokens_micro: number; tokens: number
  contract_version: 'token-v1' | 'units-v1/token-v1'
} & (
  | { mode: 'subscription'; source: 'monthly'; monthly_uses: number; valid_days: null }
  | { mode: 'payment'; source: 'prepaid'; monthly_uses: null; valid_days: number }
)
export interface BillingCatalog { unit: 'token'; scale: 10000; products: BillingProduct[] }
export type TokenBillingResult<T = undefined> = { ok: true; value: T } | { ok: false; code: string }
export interface DedicatedCommercialRunwaySnapshot {
  readonly billingProfile: 'dedicated_input_audio_v1'
  readonly billingSource: 'monthly' | 'prepaid'
  readonly rateVersion: string
  readonly meterUnit: 'audio_ms'
  readonly inputWindowSeconds: number
  readonly refillAtRemainingSeconds: number
  readonly maxTransferRealtimeMultiplier: 4
}

export interface TokenBillingSnapshot {
  relayStop?: { reason: RelayStopReason; source: BillingSource }
  runway?: DedicatedCommercialRunwaySnapshot
  balance: BillingBalance | null; source: BillingSource; watching: boolean
  checkout: 'idle' | 'opening' | 'open' | 'unknown'; error: string | null; pendingSku?: string
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v))

export function parseBillingBalance(v: unknown): BillingBalance | null {
  if (!record(v) || v.unit !== 'token' || v.scale !== 10000 || !instant(v.as_of)) return null
  const m = v.monthly, p = v.prepaid, r = v.rate
  if (!record(m) || !record(p) || !record(r) || typeof r.version !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(r.version) || !record(r.features) ||
    typeof m.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m.month) || !instant(m.resets_at) ||
    !(m.paid_through === null || instant(m.paid_through)) ||
    typeof m.status !== 'string' || !['active', 'exhausted_tokens', 'exhausted_uses', 'no_subscription', 'payment_issue'].includes(m.status) ||
    !['tokens_limit_micro', 'tokens_used_micro', 'tokens_held_micro', 'uses_limit', 'uses_used'].every(k => integer(m[k])) ||
    !integer(p.available_micro) || !integer(p.held_micro) || !Array.isArray(p.grants)) return null
  const grants: BillingBalance['prepaid']['grants'] = []
  for (const g of p.grants) {
    if (!record(g) || typeof g.source_id !== 'string' || !g.source_id || !integer(g.remaining_micro) || !integer(g.held_micro) || !instant(g.expires_at)) return null
    grants.push({ source_id: g.source_id, remaining_micro: g.remaining_micro, held_micro: g.held_micro, expires_at: g.expires_at })
  }
  const features: BillingBalance['rate']['features'] = {}
  for (const [name, f] of Object.entries(r.features)) {
    if (!record(f) || typeof f.unit !== 'string' || !integer(f.micro_per_unit) || f.micro_per_unit < 1 ||
      !integer(f.quantity_scale) || f.quantity_scale < 1 || f.quantity_scale > 1000000000) return null
    Object.defineProperty(features, name, { value: { unit: f.unit, micro_per_unit: f.micro_per_unit, quantity_scale: f.quantity_scale }, enumerable: true })
  }
  // Explicit projection: unexpected response properties (including URLs/credentials) never cross IPC.
  return { unit: 'token', scale: 10000, as_of: v.as_of,
    monthly: { month: m.month, tokens_limit_micro: m.tokens_limit_micro as number, tokens_used_micro: m.tokens_used_micro as number,
      tokens_held_micro: m.tokens_held_micro as number, uses_limit: m.uses_limit as number, uses_used: m.uses_used as number,
      resets_at: m.resets_at, paid_through: m.paid_through, status: m.status as BillingBalance['monthly']['status'] },
    prepaid: { available_micro: p.available_micro, held_micro: p.held_micro, grants },
    rate: { version: r.version, features } }
}
export function parseBillingCatalog(v: unknown): BillingCatalog | null {
  if (!record(v) || v.unit !== 'token' || v.scale !== 10000 || !Array.isArray(v.products)) return null
  const products: BillingProduct[] = [], seen = new Set<string>()
  for (const p of v.products) {
    if (!record(p) || typeof p.sku !== 'string' || !p.sku || p.sku.length > 128 || seen.has(p.sku) ||
      !integer(p.amount_jpy) || p.amount_jpy < 1 || p.amount_jpy > 1000000000 || !integer(p.tokens_micro) ||
      !integer(p.tokens) || p.tokens > 1000000000 || p.tokens_micro / 10000 !== p.tokens ||
      (p.contract_version !== 'token-v1' && p.contract_version !== 'units-v1/token-v1')) return null
    seen.add(p.sku)
    const common = { sku: p.sku, amount_jpy: p.amount_jpy, tokens_micro: p.tokens_micro, tokens: p.tokens, contract_version: p.contract_version }
    if (p.mode === 'subscription' && p.source === 'monthly' && integer(p.monthly_uses) && p.monthly_uses > 0 && p.monthly_uses <= 1000000000 && p.valid_days === null) {
      products.push({ ...common, contract_version: p.contract_version, mode: p.mode, source: p.source, monthly_uses: p.monthly_uses, valid_days: null })
    } else if (p.mode === 'payment' && p.source === 'prepaid' && p.monthly_uses === null && integer(p.valid_days) && p.valid_days > 0 && p.valid_days <= 180) {
      products.push({ ...common, contract_version: p.contract_version, mode: p.mode, source: p.source, monthly_uses: null, valid_days: p.valid_days })
    } else return null
  }
  return { unit: 'token', scale: 10000, products }
}
export function tokenCount(micro: number, locale = 'ja-JP'): string {
  return micro > 0 && micro < 10000 ? '1未満' : Math.floor(micro / 10000).toLocaleString(locale)
}
export function usagePercent(used: number, limit: number): number {
  if (limit === 0) return 0
  return used >= limit ? 100 : Math.min(99.9, used / limit * 100)
}
