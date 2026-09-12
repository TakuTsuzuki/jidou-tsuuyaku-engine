import { describe, expect, it } from 'vitest'
import { perkViews } from '../src/renderer/src/billing/perks'

describe('S68-3 特典表示はserver entitlementの有無だけで切り替わる', () => {
  const perks = [{ featureCode: 'owner_direct_contact', thresholdCumulativePaidJpy: 50_000 }]
  it('未解錠は閾値の一文、解錠済みはサポート直通の一文(ja/en)', () => {
    const locked = perkViews(perks, [], 'ja', 'ja-JP')[0]!
    expect(locked.unlocked).toBe(false)
    expect(locked.name).toBe('開発者へ直接連絡')
    expect(locked.detail).toContain('￥50,000')
    const unlocked = perkViews(perks, [{ featureCode: 'owner_direct_contact', sourceKind: 'cumulative_paid' }], 'en', 'en-US')[0]!
    expect(unlocked.unlocked).toBe(true)
    expect(unlocked.detail).toMatch(/Unlocked/u)
  })
})
