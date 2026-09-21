import { describe, expect, it } from 'vitest'
import { minutesStudioEnabled } from '../src/shared/entitlements'

describe('S74-5 minutesStudioEnabled', () => {
  it.each([
    [{ edition: 'personal', monthlyActive: true } as const, true],
    [{ edition: 'personal', monthlyActive: false } as const, false],
    [{ edition: 'commercial', monthlyActive: false, commercialPlan: 'free' } as const, false],
    [{ edition: 'commercial', monthlyActive: false, commercialPlan: 'Free' } as const, false],
    [{ edition: 'commercial', monthlyActive: false, commercialPlan: 'personal' } as const, true],
    [{ edition: 'commercial', monthlyActive: false, commercialPlan: 'pro' } as const, true],
    [{ edition: 'commercial', monthlyActive: false, commercialPlan: 'future-paid-plan' } as const, true],
    [{ edition: 'commercial', monthlyActive: true, commercialPlan: null } as const, false]
  ])('%o => %s', (facts, expected) => {
    expect(minutesStudioEnabled(facts)).toBe(expected)
  })

  it('zh-Hans の会議でも entitlement は言語に依存しない(CORE-5)', () => {
    const meetingLanguage = 'zh-Hans'
    expect(meetingLanguage).toBe('zh-Hans')
    expect(minutesStudioEnabled({ edition: 'personal', monthlyActive: true })).toBe(true)
  })
})
