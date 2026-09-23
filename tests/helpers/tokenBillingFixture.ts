export const billingBalanceFixture = () => ({ unit: 'token', scale: 10000, as_of: '2026-09-23T00:00:00Z',
  monthly: { month: '2026-09', tokens_limit_micro: 300000000, tokens_used_micro: 1, tokens_held_micro: 0,
    uses_limit: 100, uses_used: 1, resets_at: '2026-09-30T15:00:00Z', paid_through: null, status: 'active' },
  prepaid: { available_micro: 1, held_micro: 0, grants: [{ source_id: 'pi_test', held_micro: 0, remaining_micro: 1, expires_at: '2026-12-01T00:00:00Z' }] },
  rate: { version: 'test', features: {} } })
