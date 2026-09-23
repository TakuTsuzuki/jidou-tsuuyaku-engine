import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseBillingBalance, parseBillingCatalog } from '../src/shared/billing/tokenBilling'
import { billingBalanceFixture } from './helpers/tokenBillingFixture'
// Read-only producer import: no server is started and every effect port is a local fake.
import { createHandler } from '../../billing/src/app.js'
const contract = JSON.parse(readFileSync(resolve('../billing/openapi.json'), 'utf8'))
const catalogFixture = JSON.parse(readFileSync(resolve('../billing/catalog.example.json'), 'utf8'))
const rateFixture = JSON.parse(readFileSync(resolve('../billing/rates.example.json'), 'utf8'))

describe('S38-U2 consumer parity with billing OpenAPI and local U1 handler', () => {
  it('decodes the producer catalog, with no price/quantity overrides sent by the consumer', async () => {
    const handler = createHandler({ config: { catalog: catalogFixture }, store: { account: vi.fn() },
      payments: {}, authenticate: async () => ({ id: '00000000-0000-4000-8000-000000000001' }), log: vi.fn() })
    const response = await handler(new Request('https://fixture.invalid/v1/catalog', { headers: { authorization: 'Bearer fixture' } }))
    expect(response.status).toBe(200)
    const wire = await response.json()
    expect(parseBillingCatalog(wire)).toEqual(wire)
    for (const key of contract.components.schemas.Product.required) {
      const malformed = structuredClone(wire)
      delete malformed.products[0][key]
      expect(parseBillingCatalog(malformed), key).toBeNull()
    }
  })
  it('requires every published balance field, including all grant and rate fields', () => {
    const wire = { ...billingBalanceFixture(), rate: rateFixture }
    expect(parseBillingBalance(wire)).toEqual(wire)
    for (const [schema, path] of [['Balance', []], ['Monthly', ['monthly']], ['Prepaid', ['prepaid']],
      ['PrepaidGrant', ['prepaid', 'grants', 0]], ['Rate', ['rate']], ['RateFeature', ['rate', 'features', Object.keys(rateFixture.features)[0]]]] as const) {
      for (const key of contract.components.schemas[schema].required) {
        const malformed = structuredClone(wire)
        let target: any = malformed
        for (const part of path) target = target[part]
        delete target[key]
        expect(parseBillingBalance(malformed), `${schema}.${key}`).toBeNull()
      }
    }
    const first = Object.keys(rateFixture.features)[0]
    for (const invalid of [-1, 0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
      const malformed = structuredClone(wire)
      malformed.rate.features[first].micro_per_unit = invalid
      expect(parseBillingBalance(malformed)).toBeNull()
    }
  })
})
