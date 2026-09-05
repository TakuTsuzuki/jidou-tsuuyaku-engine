import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  resolveCommercialQuotaState,
  type CommercialResolvedQuotaState
} from '../src/main/commercial/billing/quotaState'
import type { CommercialQuota, CommercialResult } from '../src/main/commercial/types'
import { readCompositionRoot } from './helpers/compositionRoot'

const quota = (overrides: Partial<CommercialQuota> = {}): CommercialResult<CommercialQuota> => ({
  ok: true,
  value: {
    entitledNow: true,
    blocked: false,
    balanceJpy: 1_000,
    remainingSen: 100_000,
    estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
    warnLevelByMode: { listen: null, consecutive: null, simul: null },
    warnLevel: null,
    expiryFacts: [],
    computedAt: '2026-08-23T07:00:00.000Z',
    ...overrides
  }
})

describe('LF-18 Commercial quota resolver', () => {
  it('returns recovery_pending through the exact 15 second deadline, then fails closed', () => {
    const startedAt = Date.parse('2026-08-23T07:00:00.000Z')
    expect(resolveCommercialQuotaState(quota(), 'consecutive', {
      purchaseRecoveryStartedAt: startedAt,
      now: startedAt
    })).toEqual({ kind: 'recovery_pending', deadlineAt: startedAt + 15_000 })
    expect(resolveCommercialQuotaState(quota(), 'consecutive', {
      purchaseRecoveryStartedAt: startedAt,
      now: startedAt + 15_000
    })).toEqual({ kind: 'recovery_pending', deadlineAt: startedAt + 15_000 })
    expect(resolveCommercialQuotaState(quota(), 'consecutive', {
      purchaseRecoveryStartedAt: startedAt,
      now: startedAt + 15_001
    })).toEqual({ kind: 'unknown' })
  })

  it('maps positive quota to available and a warn level to warning', () => {
    expect(resolveCommercialQuotaState(quota(), 'consecutive')).toEqual({ kind: 'available' })
    expect(resolveCommercialQuotaState(quota({
      warnLevel: 20,
      warnLevelByMode: { listen: null, consecutive: null, simul: 20 }
    }), 'simultaneous')).toEqual({ kind: 'warning' })
  })

  it.each([
    quota({ blocked: true }),
    quota({ entitledNow: false }),
    quota({ estimatedSecondsByMode: { listen: 6_000, consecutive: 0, simul: 2_000 } })
  ])('maps blocked, unentitled, or mode seconds <= 0 to exhausted', (snapshot) => {
    expect(resolveCommercialQuotaState(snapshot, 'consecutive')).toEqual({ kind: 'exhausted' })
  })

  it('uses the requested feature mode instead of another positive lane', () => {
    const snapshot = quota({
      estimatedSecondsByMode: { listen: 0, consecutive: 3_000, simul: 0 }
    })
    expect(resolveCommercialQuotaState(snapshot, 'listen')).toEqual({ kind: 'exhausted' })
    expect(resolveCommercialQuotaState(snapshot, 'consecutive')).toEqual({ kind: 'available' })
    expect(resolveCommercialQuotaState(snapshot, 'simultaneous')).toEqual({ kind: 'exhausted' })
  })

  it('残り時間と警告を同じfeature laneから取得する', () => {
    const snapshot = quota({
      warnLevel: 5,
      warnLevelByMode: { listen: null, consecutive: 20, simul: 5 }
    })
    expect(resolveCommercialQuotaState(snapshot, 'listen')).toEqual({ kind: 'available' })
    expect(resolveCommercialQuotaState(snapshot, 'consecutive')).toEqual({ kind: 'warning' })
    expect(resolveCommercialQuotaState(snapshot, 'simultaneous')).toEqual({ kind: 'warning' })
  })

  it.each([
    { ok: false, code: 'server_unavailable' } as const,
    quota({ computedAt: '' }),
    quota({ estimatedSecondsByMode: { listen: 1, consecutive: Number.NaN, simul: 1 } })
  ])('maps failure or invalid quota to unknown', (snapshot) => {
    expect(resolveCommercialQuotaState(snapshot, 'consecutive')).toEqual({ kind: 'unknown' })
  })

  it('keeps Personal free of the Commercial quota resolver', () => {
    const personal = readFileSync(join(process.cwd(), 'src/main/personal/edition.ts'), 'utf8')
    expect(personal).not.toContain('resolveCommercialQuotaState')
    expect(personal).not.toContain('resolveQuotaState')
  })

  it('starts and clears the recovery clock in the existing production single-flight owner', () => {
    const main = readCompositionRoot()
    const singleFlight = main.slice(
      main.indexOf('function recoverPurchaseSingleFlight'),
      main.indexOf('function showBillingNotification')
    )
    expect(singleFlight.indexOf('purchaseRecoveryStartedAt = Date.now()')).toBeLessThan(
      singleFlight.indexOf('commercialEdition.recoverPurchase()')
    )
    expect(singleFlight).toContain('purchaseRecoveryStartedAt = null')
    expect(main).toMatch(/resolveQuotaState\?\.\(requestedFeature, \{\s*purchaseRecoveryStartedAt,\s*now: Date\.now\(\)/u)
  })

  it('keeps grace type-reserved and unreachable from the Commercial v1 resolver', () => {
    expectTypeOf<CommercialResolvedQuotaState>().not.toMatchTypeOf<{
      kind: 'grace'
      remainingMs: number
    }>()
    const currentV1Results = [
      resolveCommercialQuotaState(quota(), 'consecutive'),
      resolveCommercialQuotaState(quota({ warnLevel: 20 }), 'consecutive'),
      resolveCommercialQuotaState(quota({ blocked: true }), 'consecutive'),
      resolveCommercialQuotaState({ ok: false, code: 'server_unavailable' }, 'consecutive')
    ]
    expect(currentV1Results.every((result) => result.kind !== 'grace')).toBe(true)
  })
})
