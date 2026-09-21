export interface MinutesStudioFacts {
  readonly edition: 'personal' | 'commercial'
  readonly monthlyActive: boolean
  readonly commercialPlan?: string | null
}

/** CORE-0b: owner 2026-09-21 暂定: 月額パワーアップに含める。 */
export function minutesStudioEnabled(facts: MinutesStudioFacts): boolean {
  if (facts.edition === 'personal') return facts.monthlyActive
  const plan = facts.commercialPlan?.trim().toLowerCase()
  return typeof plan === 'string' && plan.length > 0 && plan !== 'free'
}
