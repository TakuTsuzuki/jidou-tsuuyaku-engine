import { describe, expect, it } from 'vitest'
import fixture from './fixtures/pricingModel.json'
import { parsePricingPresentationV2 } from '../src/shared/billing/pricingPresentation'
import { pricingModelView, tierFromProfilePlan } from '../src/shared/billing/pricingModel'
const preview = parsePricingPresentationV2(fixture)!
const tiers = { ...preview, pricingModel: { active: 'tiers' as const, options: ['tiers' as const] } }
describe('S71-2 単一selector / S71-6 localAllowance', () => {
  it('doorsは現行のsidebar・扉Bを維持しメーターなし', () => {
    const view = pricingModelView(preview, { tier: 'pro', localUsedSecondsThisMonth: null, balanceJpy: 2000 })
    expect(view.model).toBe('doors')
    expect(view.sidebarFoot).toEqual({ label: ['無料プラン', 'Free plan'], action: ['パワーアップ', 'Power up'], beta: true })
    expect(view.doorB.kind).toBe('power_up')
    expect(view.profileMeters).toBeNull()
    expect(view.showBalanceBlock).toBe(true)
    expect(view.tipNudgeEligible).toBe(true)
    expect(view.localAllowance).toEqual({ kind: 'unlimited' })
  })
  it.each(['free', 'basic', 'pro'] as const)('tiers %sの3分岐と資格を同時に投影', (tier) => {
    const view = pricingModelView(tiers, { tier, localUsedSecondsThisMonth: null, balanceJpy: 2000 })
    expect(view.doorB.kind).toBe('plans')
    expect(view.showBalanceBlock).toBe(false)
    expect(view.profileMeters!.local.resetDay).toBe(tier === 'free' ? 1 : null)
    expect(view.profileMeters!.local.usedHours).toBeNull()
    expect(view.profileMeters!.cloud).toEqual({ balanceJpy: 2000, hours: 2.2 })
    expect(view.tipNudgeEligible).toBe(tier === 'free')
    expect(view.localAllowance).toEqual(tier === 'free' ? { kind: 'monthly_hours', hours: 4.5 } : { kind: 'unlimited' })
  })
  it('推定時間は料金データから、計測nullは0にしない', () => {
    const view = pricingModelView(tiers, { tier: 'free', localUsedSecondsThisMonth: 7560, balanceJpy: null })
    expect(view.profileMeters!.local.usedHours).toBe(2.1)
    expect(view.profileMeters!.cloud).toBeNull()
    if (view.doorB.kind !== 'plans') throw Error('plans')
    expect(view.doorB.rows.map(r => r.boostHours)).toEqual([0, 0.33, 4.4])
    const changed = { ...tiers, tiers: { ...tiers.tiers!, typicalHoursPer1000Jpy: 2 } }
    const next = pricingModelView(changed, { tier: 'free', localUsedSecondsThisMonth: null, balanceJpy: 1000 })
    expect(next.profileMeters!.cloud!.hours).toBe(2)
  })
  it('未知planと価格表なしはfree/無制限へ', () => {
    for (const plan of [null, 'unknown', 'personal', 'Boost（UIプレビュー）']) expect(tierFromProfilePlan(plan)).toBe('free')
    expect(tierFromProfilePlan('basic')).toBe('basic'); expect(tierFromProfilePlan('pro')).toBe('pro')
    expect(pricingModelView(null, { tier: 'free', localUsedSecondsThisMonth: null, balanceJpy: null }).localAllowance.kind).toBe('unlimited')
  })
})


import { readPricingModelPreview } from '../src/main/runtime/pricingModelPreview'
describe('S71 preview fixture guard', () => {
  it('本番はenvを一切読まず、previewだけ有限の利用秒と閉じた値を渡す', () => {
    const forbidden = new Proxy({}, { get() { throw Error('production env read') } })
    expect(readPricingModelPreview(false, forbidden)).toBeNull()
    expect(readPricingModelPreview(true, { JIDO_E2E_PRICING_MODEL: 'tiers', JIDO_E2E_PRICING_TIER: 'pro', JIDO_E2E_LOCAL_USED_SECONDS: '7560' })).toEqual({ model: 'tiers', tier: 'pro', localUsedSecondsThisMonth: 7560 })
    expect(readPricingModelPreview(true, { JIDO_E2E_PRICING_MODEL: 'x', JIDO_E2E_PRICING_TIER: 'x', JIDO_E2E_LOCAL_USED_SECONDS: 'Infinity' })).toEqual({})
    expect(readPricingModelPreview(true, { JIDO_E2E_LOCAL_USED_SECONDS: '' })).toEqual({})
  })
})
