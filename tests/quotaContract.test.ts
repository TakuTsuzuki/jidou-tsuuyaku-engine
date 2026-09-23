import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBillingBalance } from '../src/shared/billing/tokenBilling'
import { billingBalanceFixture } from './helpers/tokenBillingFixture'
const schemas = JSON.parse(readFileSync(resolve('../billing/openapi.json'), 'utf8')).components.schemas

describe('S38-U2 engine balance DTO ⇔ dedicated billing OpenAPI', () => {
  it('monthly and prepaid holds are required nonnegative safe micro integers, without a legacy zero default', () => {
    expect(schemas.Monthly.required).toContain('tokens_held_micro')
    expect(schemas.Prepaid.required).toContain('held_micro')
    expect(schemas.Micro).toMatchObject({ type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
    const good = billingBalanceFixture()
    expect(parseBillingBalance(good)?.prepaid.held_micro).toBe(0)
    for (const value of [undefined, -1, null, '0', Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseBillingBalance({ ...good, prepaid: { ...good.prepaid, held_micro: value } })).toBeNull()
    }
  })
  it('preserves every required top-level and monthly/prepaid field without yen or estimated-time projection', () => {
    const parsed = parseBillingBalance(billingBalanceFixture())!
    for (const key of schemas.Balance.required) expect(parsed).toHaveProperty(key)
    for (const key of schemas.Monthly.required) expect(parsed.monthly).toHaveProperty(key)
    for (const key of schemas.Prepaid.required) expect(parsed.prepaid).toHaveProperty(key)
    expect(parsed).not.toHaveProperty('balanceJpy')
    expect(parsed).not.toHaveProperty('estimatedSecondsByMode')
  })
  it('the production auth consumer no longer invokes legacy billing paths', () => {
    const source = readFileSync(resolve('src/main/commercial/auth.ts'), 'utf8')
    for (const path of ['/api/quota', '/api/catalog', '/api/purchases/']) expect(source).not.toContain(path)
    expect(source).toContain("this.billingRequest('/v1/balance')")
    expect(source).toContain("this.billingRequest('/v1/catalog')")
    // The explicitly excluded nonbilling API remains separately routed.
    expect(source).toContain("'/api/consents/current'")
    expect(source).toContain("'/api/me'")
  })
})
