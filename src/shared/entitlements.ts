export interface MinutesStudioFacts {
  readonly edition: 'personal' | 'commercial'
  readonly monthlyActive: boolean
  readonly commercialPlan?: string | null
}

/**
 * CORE-0b: owner 2026-09-21 暫定: Commercial では月額パワーアップに含める。
 * S74-5(v3, owner 2026-09-23): Personal edition は所有者本人の BYOK 版で課金経路を持たない(P-09)。
 * 端末内の支払い事実は server から供給されず立たないため、Personal では常に使える。
 */
export function minutesStudioEnabled(facts: MinutesStudioFacts): boolean {
  if (facts.edition === 'personal') return true
  const plan = facts.commercialPlan?.trim().toLowerCase()
  return typeof plan === 'string' && plan.length > 0 && plan !== 'free'
}
