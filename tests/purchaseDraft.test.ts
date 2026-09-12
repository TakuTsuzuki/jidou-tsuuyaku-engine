import { describe, expect, it } from 'vitest'
import { clampTicketQuantity, decidePurchaseDraft, type PurchaseDraftContext } from '../src/shared/billing/purchaseDraft'
import { pairRouteFacts, routeForPair } from '../src/shared/pairRoute'

const context: PurchaseDraftContext = {
  ticketPriceJpy: 1000, ticketCreditSen: 100000,
  topUp: { kind: 'customer_set', minJpy: 100, maxJpy: 1_000_000, cadence: 'one_time' }, topUpHighAmountJpy: 15_000,
  support: [
    { kind: 'customer_set', minJpy: 0, maxJpy: 1_000_000, cadence: 'one_time' },
    { kind: 'customer_set', minJpy: 0, maxJpy: 1_000_000, cadence: 'monthly' }
  ], supportHighAmountJpy: 15_000
}

describe('S68-7 購入draftは1つの判定で合計・残高・二重確認の要否を返す', () => {
  it('チケットは枚数×単価、1〜30枚に丸め、残高は枚数×creditSen', () => {
    expect(clampTicketQuantity(0)).toBe(1); expect(clampTicketQuantity(99)).toBe(30); expect(clampTicketQuantity(2.4)).toBe(2)
    expect(decidePurchaseDraft({ kind: 'tickets', quantity: 3 }, context)).toEqual({ kind: 'ready', totalJpy: 3000, confirmation: { kind: 'proceed' }, creditSen: 300000 })
  })
  it('owner-12: 枚数がセットに一致すればセット価格、それ以外は枚数×単価。残高は枚数×creditSen', () => {
    const ctx = { ticketPriceJpy: 1000, ticketCreditSen: 100000, ticketBundles: [{ tickets: 1, priceJpy: 1000 }, { tickets: 3, priceJpy: 2850 }, { tickets: 5, priceJpy: 4500 }], topUp: null, topUpHighAmountJpy: null, support: [], supportHighAmountJpy: null }
    expect(decidePurchaseDraft({ kind: 'tickets', quantity: 3 }, ctx)).toEqual({ kind: 'ready', totalJpy: 2850, confirmation: { kind: 'proceed' }, creditSen: 300000 })
    expect(decidePurchaseDraft({ kind: 'tickets', quantity: 5 }, ctx)).toEqual({ kind: 'ready', totalJpy: 4500, confirmation: { kind: 'proceed' }, creditSen: 500000 })
    expect(decidePurchaseDraft({ kind: 'tickets', quantity: 2 }, ctx)).toEqual({ kind: 'ready', totalJpy: 2000, confirmation: { kind: 'proceed' }, creditSen: 200000 })
  })
  it('チャージは100円未満を拒み、閾値以上は額の再確認、残高は1円=100銭', () => {
    expect(decidePurchaseDraft({ kind: 'top_up', amountJpy: 50 }, context)).toEqual({ kind: 'invalid', reason: 'below_min' })
    expect(decidePurchaseDraft({ kind: 'top_up', amountJpy: 0 }, context)).toEqual({ kind: 'invalid', reason: 'below_min' })
    expect(decidePurchaseDraft({ kind: 'top_up', amountJpy: 20_000 }, context)).toEqual({ kind: 'ready', totalJpy: 20_000, confirmation: { kind: 'confirm_again', amountJpy: 20_000, thresholdJpy: 15_000 }, creditSen: 2_000_000 })
    expect(decidePurchaseDraft({ kind: 'top_up', amountJpy: 500 }, { ...context, topUp: null })).toEqual({ kind: 'invalid', reason: 'invalid_term' })
  })
  it('応援は0円=無料継続、残高は付与しない、月額はcadenceで条件を引く', () => {
    expect(decidePurchaseDraft({ kind: 'support', amountJpy: 0, cadence: 'one_time' }, context)).toEqual({ kind: 'free_continue' })
    expect(decidePurchaseDraft({ kind: 'support', amountJpy: 3000, cadence: 'monthly' }, context)).toEqual({ kind: 'ready', totalJpy: 3000, confirmation: { kind: 'proceed' }, creditSen: null })
    expect(decidePurchaseDraft({ kind: 'support', amountJpy: 3000, cadence: 'monthly' }, { ...context, support: [] })).toEqual({ kind: 'invalid', reason: 'invalid_term' })
  })
})

describe('S69-1 実測被覆から引くペアの事実(Core 12、自分=ja)', () => {
  it('zh-Hansは端末内完結、arは聞き取り強化、同一言語は端末内、cloudはcatalogのdirect pairから', () => {
    // catalog直接pairはen-hubのみqualified(T105): zh-Hans→jaはcloud未qualifiedでも端末内で足りるので local
    expect(pairRouteFacts('zh-Hans', 'ja')).toEqual({ localCaptionsQualified: true, appleSpeechSupported: true, cloudQualified: false })
    expect(pairRouteFacts('ar', 'en')).toEqual({ localCaptionsQualified: true, appleSpeechSupported: false, cloudQualified: true })
    expect(routeForPair('zh-Hans', 'ja')).toEqual({ kind: 'local' })
    expect(routeForPair('ar', 'ja')).toEqual({ kind: 'boost_enhances_speech' })
    expect(routeForPair('vi', 'ja')).toEqual({ kind: 'boost_enhances_speech' })
    expect(routeForPair('ja', 'ja')).toEqual({ kind: 'local' })
    expect(routeForPair('sv', 'ja')).toEqual({ kind: 'unavailable' })
  })
})
