import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import {
  BILLING_EFFECT_TYPES,
  BILLING_EVENT_TYPES,
  billingStateSyncEvent,
  dispatchBillingEvent,
  initialBillingState,
  purchaseStatusEventFromWire
} from '../src/renderer/src/billing/reducer'
import { createCommercialEditionBillingGateway } from '../src/renderer/src/commercial/billing'

const wireCredited = {
  purchaseAttemptId: 'pur_wire_A',
  state: 'credited',
  watcher: 'idle',
  supportReference: null,
  localSupportReference: null
} as const

describe('S38-3 / S38-4 / T123 billing reducer wiring', () => {
  it('confirming中のpurchase_status pushはsurfaceと確認UIを保持してserver軸だけ同期する', () => {
    const confirming = {
      ...initialBillingState(),
      surface: 'open_purchase' as const,
      purchaseUi: { kind: 'confirming', snapshotId: 'catalog_A' } as const
    }
    const event = purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_older',
      state: 'payment_processing',
      watcher: 'active',
      supportReference: null,
      localSupportReference: null
    })

    expect(event).not.toBeNull()
    const next = dispatchBillingEvent(confirming, event!, vi.fn()).state
    expect(next).toMatchObject({
      surface: 'open_purchase',
      purchaseUi: { kind: 'confirming', snapshotId: 'catalog_A' },
      activeAttemptId: 'pur_older',
      serverPurchase: 'payment_processing',
      watcher: 'active'
    })
  })

  it('同じcredited pushを2回dispatchしても通知effectは1回だけ実行する', () => {
    const announce = vi.fn()
    const event = purchaseStatusEventFromWire(wireCredited)
    expect(event).not.toBeNull()

    const first = dispatchBillingEvent(initialBillingState(), event!, announce)
    const second = dispatchBillingEvent(first.state, event!, announce)

    expect(second.state.serverPurchase).toBe('credited')
    expect(announce).toHaveBeenCalledTimes(1)
    expect(announce).toHaveBeenCalledWith({ type: 'ANNOUNCE_CREDITED', attemptId: 'pur_wire_A' })
  })

  it('push/pull/recheckは同じwire入力から同じBillingStateへ収束する', async () => {
    const api = {
      billingParityFixture: vi.fn().mockResolvedValue(null),
      commercialQuota: vi.fn().mockResolvedValue({ ok: true, value: {
        balanceJpy: 1_000,
        estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
        warnLevel: null,
        computedAt: '2026-08-26T00:00:00Z'
      } }),
      commercialBillingCatalog: vi.fn().mockResolvedValue({ ok: true, value: {
        catalogSnapshotId: 'catalog_A',
        product: {
          amountJpy: 1_000,
          creditSen: 100_000,
          creditExpiresInDays: 180,
          recurring: false,
          taxTreatment: 'tax_included',
          estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
          estimateComputedAt: '2026-08-26T00:00:00Z'
        },
        legalDocuments: []
      } }),
      commercialBillingStatus: vi.fn().mockResolvedValue({ ok: true, value: wireCredited }),
      commercialBillingRecheck: vi.fn().mockResolvedValue(wireCredited)
    }
    const gateway = createCommercialEditionBillingGateway(() => api as never)
    const event = purchaseStatusEventFromWire(wireCredited)
    expect(event).not.toBeNull()

    const push = dispatchBillingEvent(initialBillingState(), event!, vi.fn()).state
    const snapshot = await gateway.loadSnapshot('ja-JP')
    const rechecked = await gateway.recheck()
    const pull = dispatchBillingEvent(initialBillingState(), billingStateSyncEvent(snapshot.state!), vi.fn()).state
    const recheck = dispatchBillingEvent(initialBillingState(), billingStateSyncEvent(rechecked!), vi.fn()).state

    expect(push).toEqual(pull)
    expect(pull).toEqual(recheck)
    expect(api.commercialBillingStatus).toHaveBeenCalledTimes(1)
    expect(api.commercialBillingRecheck).toHaveBeenCalledTimes(1)
  })

  it('export済みevent/effectはすべて実配線され、AppのBillingState書込口はdispatcherだけである', () => {
    const app = readFileSync('src/renderer/src/App.tsx', 'utf8')
    const reducer = readFileSync('src/renderer/src/billing/reducer.ts', 'utf8')
    const commercial = readFileSync('src/renderer/src/commercial/billing.ts', 'utf8')
    for (const type of BILLING_EVENT_TYPES) {
      expect(app, `unwired BillingEvent ${type}`).toContain(`'${type}'`)
    }
    for (const type of BILLING_EFFECT_TYPES) {
      expect(app, `unexecuted BillingEffect ${type}`).toMatch(new RegExp(`case ['"]${type}['"]`))
    }
    expect(app.match(/setBillingState\s*\(/gu)).toHaveLength(1)
    expect(commercial).toContain('purchaseStatusEventFromWire(value)')
    expect(reducer.match(/function purchaseStatusEventFromWire/gu)).toHaveLength(1)
  })
})
