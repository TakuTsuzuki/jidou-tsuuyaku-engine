import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CUSTOMER_SET_OUTER_RANGE_JPY,
  decideHighAmountConfirmation,
  DEFAULT_LOCAL_ALLOWANCE,
  decideCustomerSetAmount,
  featureUnlocked,
  legalCopyViolations,
  localAllowanceState,
  parseFeatureEntitlements,
  parseLocalAllowance,
  validCustomerSetTerm,
  type CustomerSetTerm
} from '../src/shared/billing/flexiblePricing'

describe('S68-1 端末内の利用枠は設定可能で、現状は無制限(DEC-37)', () => {
  it('既定は無制限で、policyが壊れていても無制限へ倒す(表示事実でfail-closedにしない)', () => {
    expect(DEFAULT_LOCAL_ALLOWANCE).toEqual({ kind: 'unlimited' })
    expect(parseLocalAllowance(undefined)).toEqual({ kind: 'unlimited' })
    expect(parseLocalAllowance({ kind: 'monthly_hours', hours: 0 })).toEqual({ kind: 'unlimited' })
    expect(parseLocalAllowance({ kind: 'monthly_hours', hours: 6.5 })).toEqual({ kind: 'monthly_hours', hours: 6.5 })
    expect(parseLocalAllowance({ kind: 'monthly_hours', hours: 6 })).toEqual({ kind: 'monthly_hours', hours: 6 })
    expect(localAllowanceState({ kind: 'unlimited' }, 10 ** 9)).toEqual({ kind: 'unlimited' })
  })

  it('N時間を設定したときだけ残量と枯渇を導出する', () => {
    const six = { kind: 'monthly_hours', hours: 6 } as const
    expect(localAllowanceState(six, 0)).toEqual({ kind: 'remaining', hours: 6, remainingSeconds: 21_600 })
    expect(localAllowanceState(six, 21_599)).toEqual({ kind: 'remaining', hours: 6, remainingSeconds: 1 })
    expect(localAllowanceState(six, 21_600)).toEqual({ kind: 'exhausted', hours: 6 })
    expect(localAllowanceState(six, Number.NaN)).toEqual({ kind: 'remaining', hours: 6, remainingSeconds: 21_600 })
  })
})

describe('S68-2 任意額(customer_set)はserviceの対価で、0円はcheckoutへ送らない', () => {
  const term: CustomerSetTerm = { kind: 'customer_set', minJpy: 0, maxJpy: 100_000, cadence: 'one_time' }

  it('運営版の外枠0〜1,000,000円の内側でだけ商品範囲を宣言できる', () => {
    expect(CUSTOMER_SET_OUTER_RANGE_JPY).toEqual({ min: 0, max: 1_000_000 })
    expect(validCustomerSetTerm(term)).toBe(true)
    expect(validCustomerSetTerm({ ...term, maxJpy: 1_000_001 })).toBe(false)
    expect(validCustomerSetTerm({ ...term, minJpy: -1 })).toBe(false)
    expect(validCustomerSetTerm({ ...term, minJpy: 500, maxJpy: 100 })).toBe(false)
    expect(validCustomerSetTerm({ ...term, minJpy: 0.5 })).toBe(false)
  })

  it('1円刻みの税込整数だけを受け、0円は無償継続、範囲外は理由付きで拒む', () => {
    expect(decideCustomerSetAmount(0, term)).toEqual({ kind: 'free_continue' })
    expect(decideCustomerSetAmount(500, term)).toEqual({ kind: 'checkout', amountJpy: 500, cadence: 'one_time' })
    expect(decideCustomerSetAmount(50_000, { ...term, cadence: 'monthly' })).toEqual({ kind: 'checkout', amountJpy: 50_000, cadence: 'monthly' })
    expect(decideCustomerSetAmount(499.5, term)).toEqual({ kind: 'invalid', reason: 'not_integer' })
    expect(decideCustomerSetAmount(100_001, term)).toEqual({ kind: 'invalid', reason: 'above_max' })
    expect(decideCustomerSetAmount(50, { ...term, minJpy: 100 })).toEqual({ kind: 'invalid', reason: 'below_min' })
    expect(decideCustomerSetAmount(100, { ...term, maxJpy: 2_000_000 })).toEqual({ kind: 'invalid', reason: 'invalid_term' })
  })
})

describe('S68-3 特典はserverのfeature_entitlementsを読むだけで、engineは閾値を持たない', () => {
  it('欠落・不正行は「特典なし」として読み、cumulative_paidを特別扱いしない', () => {
    expect(parseFeatureEntitlements(undefined)).toEqual([])
    expect(parseFeatureEntitlements('developer_contact')).toEqual([])
    const parsed = parseFeatureEntitlements([
      { feature_code: 'developer_contact', source_kind: 'cumulative_paid' },
      { feature_code: 'beta_lab', source_kind: 'plan' },
      { feature_code: '', source_kind: 'plan' },
      { feature_code: 'x' },
      null
    ])
    expect(parsed).toEqual([
      { featureCode: 'developer_contact', sourceKind: 'cumulative_paid' },
      { featureCode: 'beta_lab', sourceKind: 'plan' }
    ])
    expect(featureUnlocked(parsed, 'developer_contact')).toBe(true)
    expect(featureUnlocked(parsed, 'unknown')).toBe(false)
    expect(featureUnlocked([], 'developer_contact')).toBe(false)
  })
})

describe('S68-4 法的文面は「対価」で書き、寄付・預り金・景品の語を使わない', () => {
  it('禁止語を検出する', () => {
    expect(legalCopyViolations('ご支援は対価として受領します')).toEqual([])
    expect(legalCopyViolations('寄付として預けるプレゼント')).toEqual(['寄付', '預ける', 'プレゼント'])
  })

  it('既存の課金文面・法定表示・カタログに禁止語が無い', () => {
    const files = [
      'src/renderer/src/billing/copy.ts',
      'src/renderer/src/billing/AccountBillingSurface.tsx',
      'src/renderer/src/commercial/errorCopy.ts',
      'src/renderer/src/commercial/account.tsx',
      'src/shared/billing/personal-billing-source-catalog.json',
      'src/shared/billing/personal-billing-presentation.json'
    ]
    for (const file of files) {
      const text = readFileSync(resolve(__dirname, '..', file), 'utf8')
      expect(legalCopyViolations(text), file).toEqual([])
    }
  })
})

describe('S68-6 一定額以上の任意額は二重確認画面を出す(閾値はserver商品設定の投影)', () => {
  it('閾値未満・閾値なしはそのまま、閾値以上は額を再表示して再承諾を求める', () => {
    expect(decideHighAmountConfirmation(9_999, 10_000)).toEqual({ kind: 'proceed' })
    expect(decideHighAmountConfirmation(10_000, 10_000)).toEqual({ kind: 'confirm_again', amountJpy: 10_000, thresholdJpy: 10_000 })
    expect(decideHighAmountConfirmation(1_000_000, null)).toEqual({ kind: 'proceed' })
  })
})


describe('S71-6 小数の端末内月次上限', () => {
  it('4.5時間を保持し境界16200秒で枯渇する', () => {
    const allowance = parseLocalAllowance({ kind: 'monthly_hours', hours: 4.5 })
    expect(allowance).toEqual({ kind: 'monthly_hours', hours: 4.5 })
    expect(localAllowanceState(allowance, 16200)).toEqual({ kind: 'exhausted', hours: 4.5 })
    for (const hours of [Infinity, NaN, 0, -1, '4.5']) expect(parseLocalAllowance({ kind: 'monthly_hours', hours })).toEqual({ kind: 'unlimited' })
  })
})
