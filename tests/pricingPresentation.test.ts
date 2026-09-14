import { describe, expect, it } from 'vitest'
import { parsePricingPresentationV2 } from '../src/shared/billing/pricingPresentation'

/** The exact key shape fixed with the pricing session (2026-09-12) for owner-9. */
const fixture = {
  schemaVersion: 'JidoTsuyakuPricingPresentation/v2',
  policyVersion: 'pricing-2026-09-12-owner-9',
  liveSaleAllowed: false,
  local: { allowance: { kind: 'unlimited' }, hourCapConfigurable: true },
  boost: {
    ticketPriceJpy: 1000, creditSen: 100000, validityDays: 180,
    hourEstimatePhrase: '同時通訳をオンにしている時間で約1時間(目安)', volumeDiscount: false,
    topUp: { minJpy: 100, maxJpy: 1000000 }
  },
  support: {
    kind: 'customer_set', minJpy: 0, maxJpy: 1000000, cadences: ['one_time', 'monthly'], grantsBoostBalance: false,
    perks: [{ featureCode: 'owner_direct_contact', thresholdCumulativePaidJpy: 50000 }]
  },
  automaticPurchase: { defaultEnabled: false, thresholdSen: 50000, purchaseTickets: 3, spendCapDecided: false },
  promotionalBoost: { automaticSignupGrant: false, delivery: 'coupon_only' }
}

describe('S68-5 価格投影v2は固定keyで読み、逸脱は「価格表なし」へ倒す', () => {
  it('owner-9の投影を型付きで読み、支援条件をcadenceごとのCustomerSetTermへ展開する', () => {
    const parsed = parsePricingPresentationV2(fixture)
    expect(parsed).not.toBeNull()
    expect(parsed!.policyVersion).toBe('pricing-2026-09-12-owner-9')
    expect(parsed!.local).toEqual({ allowance: { kind: 'unlimited' }, hourCapConfigurable: true })
    expect(parsed!.boost).toEqual({
      ticketPriceJpy: 1000, creditSen: 100000, validityDays: 180,
      hourEstimatePhrase: '同時通訳をオンにしている時間で約1時間(目安)', volumeDiscount: false,
      bundles: [{ tickets: 1, priceJpy: 1000 }],
      topUp: { kind: 'customer_set', minJpy: 100, maxJpy: 1000000, cadence: 'one_time' },
      topUpHighAmountDoubleConfirmationJpy: null
    })
    expect(parsed!.support.terms).toEqual([
      { kind: 'customer_set', minJpy: 0, maxJpy: 1000000, cadence: 'one_time' },
      { kind: 'customer_set', minJpy: 0, maxJpy: 1000000, cadence: 'monthly' }
    ])
    expect(parsed!.support.perks).toEqual([{ featureCode: 'owner_direct_contact', thresholdCumulativePaidJpy: 50000 }])
    expect(parsed!.support.grantsBoostBalance).toBe(false)
    expect(parsed!.support.highAmountDoubleConfirmationJpy).toBeNull()
  })

  it('任意額チャージと二重確認閾値(server商品設定の投影)を読み、閾値未公開はnull', () => {
    const withThresholds = parsePricingPresentationV2({ ...fixture,
      boost: { ...fixture.boost, topUp: { minJpy: 100, maxJpy: 1000000, highAmountDoubleConfirmationJpy: 10000 } },
      support: { ...fixture.support, highAmountDoubleConfirmationJpy: 10000 } })
    expect(withThresholds!.boost.topUpHighAmountDoubleConfirmationJpy).toBe(10000)
    expect(withThresholds!.support.highAmountDoubleConfirmationJpy).toBe(10000)
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, topUp: undefined } })!.boost.topUp).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, topUp: { minJpy: 1000, maxJpy: 100 } } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, support: { ...fixture.support, highAmountDoubleConfirmationJpy: 0 } })).toBeNull()
  })

  it('旧v1形・段階割引・残高付与する支援・不正な範囲はnull(価格を出さない)', () => {
    expect(parsePricingPresentationV2({ ...fixture, schemaVersion: 'JidoTsuyakuPricingPresentation/v1' })).toBeNull()
    // owner-12: sets are allowed only when declared as bundles (ascending, per-ticket price never rising, 1-ticket = unit price)
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, volumeDiscount: true } })!.boost.bundles).toEqual([{ tickets: 1, priceJpy: 1000 }])
    const sets = [{ tickets: 1, priceJpy: 1000 }, { tickets: 3, priceJpy: 2850 }, { tickets: 5, priceJpy: 4500 }]
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, volumeDiscount: true, bundles: sets } })!.boost.bundles).toEqual(sets)
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, volumeDiscount: false, bundles: sets } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, volumeDiscount: true, bundles: [{ tickets: 1, priceJpy: 900 }] } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, volumeDiscount: true, bundles: [{ tickets: 1, priceJpy: 1000 }, { tickets: 3, priceJpy: 3300 }] } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, support: { ...fixture.support, grantsBoostBalance: true } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, support: { ...fixture.support, maxJpy: 1000000.5 } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, support: { ...fixture.support, cadences: ['yearly'] } })).toBeNull()
    expect(parsePricingPresentationV2({ ...fixture, boost: { ...fixture.boost, ticketPriceJpy: 0 } })).toBeNull()
    expect(parsePricingPresentationV2(null)).toBeNull()
  })

  it('端末内のN時間設定は投影から読み、壊れていれば無制限へ倒す(S68-1)', () => {
    const capped = parsePricingPresentationV2({ ...fixture, local: { allowance: { kind: 'monthly_hours', hours: 6 }, hourCapConfigurable: true } })
    expect(capped!.local.allowance).toEqual({ kind: 'monthly_hours', hours: 6 })
    const broken = parsePricingPresentationV2({ ...fixture, local: { allowance: 'six', hourCapConfigurable: true } })
    expect(broken!.local.allowance).toEqual({ kind: 'unlimited' })
  })
})


import owner13 from './fixtures/pricingModel.json'
describe('S71-1 モデルは正本のデータ', () => {
  it('欠落はdoors、旧monthlyPlanは読まずdoors.monthlyPlanを読む', () => {
    expect(parsePricingPresentationV2(fixture)!.pricingModel).toEqual({ active: 'doors', options: ['doors'] })
    expect(parsePricingPresentationV2({ ...fixture, monthlyPlan: { priceJpy: 999 } })!.monthlyPlan).toBeNull()
    expect(parsePricingPresentationV2(owner13)!.monthlyPlan).toEqual({ priceJpy: 500 })
    expect(parsePricingPresentationV2({ ...owner13, pricingModel: { active: 'tiers', options: ['doors', 'tiers'] } })!.tiers).toEqual(owner13.tiers)
  })
  it.each([null, {}, { active: 'invalid', options: ['doors'] }, { active: 'tiers', options: ['doors'] }, { active: 'doors', options: ['invalid'] }])('不正モデル%jは価格表なし', (pricingModel) => {
    expect(parsePricingPresentationV2({ ...owner13, pricingModel })).toBeNull()
  })
  it.each(['free', 'basic', 'pro'] as const)('各tier %sの価格・上限・込み残高を検査する', (tier) => {
    for (const [key, values] of Object.entries({ priceJpy: [-1, 0.5, NaN], localMonthlyHours: [0, -1, Infinity, '4.5'], includedBoostSenPerMonth: [-1, 0.5, Infinity] })) {
      for (const value of values) expect(parsePricingPresentationV2({ ...owner13, tiers: { ...owner13.tiers, [tier]: { ...owner13.tiers[tier], [key]: value } } })).toBeNull()
    }
    for (const value of [0, -1, Infinity, '1.1']) expect(parsePricingPresentationV2({ ...owner13, tiers: { ...owner13.tiers, typicalHoursPer1000Jpy: value } })).toBeNull()
    expect(parsePricingPresentationV2({ ...owner13, pricingModel: { active: 'tiers', options: ['tiers'] }, tiers: undefined })).toBeNull()
  })
})
