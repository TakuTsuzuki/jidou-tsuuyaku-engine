import { describe, expect, it, vi } from 'vitest'
import { logoutCommercialResources } from '../../src/main/commercial/edition'
import { validateCommercialEnvironmentPair } from '../../src/main/commercial/config'
import { COMMERCIAL_LAUNCH_MODES, COMMERCIAL_LAUNCH_PROFILE, hasExactCommercialLaunchModes } from '../../src/shared/commercialLaunchProfile'

describe('0.3 commercial client lifecycle', () => {
  it('logout seals purchase watchers, drains relay, then commits signed-out state', async () => {
    const order: string[] = []
    const result = await logoutCommercialResources({
      sealAdmission: () => { order.push('auth-sealed') },
      disposePurchase: () => { order.push('purchase-sealed') },
      stopRelay: async () => { order.push('relay-drained') },
      commitLogout: () => { order.push('auth-tombstone'); return { ok: true, value: undefined } },
      releaseAdmission: () => { order.push('auth-released') }
    })
    expect(result).toEqual({ ok: true, value: undefined })
    expect(order).toEqual(['auth-sealed', 'purchase-sealed', 'relay-drained', 'auth-tombstone', 'auth-released'])
  })

  it('relay terminal failure still commits signed-out tombstone and reports degraded result', async () => {
    const commit = vi.fn(() => ({ ok: true as const, value: undefined }))
    await expect(logoutCommercialResources({
      sealAdmission: vi.fn(),
      disposePurchase: vi.fn(),
      stopRelay: async () => { throw new Error('relay drain failed') },
      commitLogout: commit,
      releaseAdmission: vi.fn()
    })).resolves.toEqual({ ok: false, code: 'server_unavailable' })
    expect(commit).toHaveBeenCalledOnce()
  })

  it('meeting/relay hang uses one total deadline then commits tombstone', async () => {
    const commit = vi.fn(() => ({ ok: true as const, value: undefined }))
    const started = Date.now()
    const result = await logoutCommercialResources({
      sealAdmission: vi.fn(),
      disposePurchase: vi.fn(),
      stopActiveMeeting: () => new Promise<void>(() => undefined),
      stopRelay: () => new Promise<void>(() => undefined),
      commitLogout: commit,
      releaseAdmission: vi.fn(),
      totalDeadlineMs: 15
    })
    expect(Date.now() - started).toBeLessThan(250)
    expect(result).toEqual({ ok: false, code: 'server_unavailable' })
    expect(commit).toHaveBeenCalledOnce()
  })

  it('stops an active meeting before relay drain and durable logout', async () => {
    const order: string[] = []
    await logoutCommercialResources({
      sealAdmission: () => { order.push('auth-sealed') },
      disposePurchase: () => { order.push('purchase-sealed') },
      stopActiveMeeting: async () => { order.push('meeting-stopped') },
      stopRelay: async () => { order.push('relay-drained') },
      commitLogout: () => { order.push('auth-tombstone'); return { ok: true, value: undefined } },
      releaseAdmission: () => { order.push('auth-released') }
    })
    expect(order).toEqual(['auth-sealed', 'purchase-sealed', 'meeting-stopped', 'relay-drained', 'auth-tombstone', 'auth-released'])
  })

  it('propagates typed incomplete meeting result through logout while still committing tombstone', async () => {
    const outcome = {
      kind: 'incomplete' as const,
      issues: [{ stage: 'remote-flush' as const, kind: 'timeout' as const, reason: 'provider-terminal-timeout' }]
    }
    await expect(logoutCommercialResources({
      sealAdmission: vi.fn(),
      disposePurchase: vi.fn(),
      stopActiveMeeting: async () => outcome,
      stopRelay: async () => undefined,
      commitLogout: () => ({ ok: true as const, value: undefined }),
      releaseAdmission: vi.fn()
    })).resolves.toEqual({ ok: false, code: 'server_unavailable', meetingOutcome: outcome })
  })
})

describe('0.3 commercial live environment preflight', () => {
  it('allows explicit live/live only', () => {
    expect(validateCommercialEnvironmentPair('live', 'live')).toEqual({ ok: true, environment: 'live' })
  })

  it.each([
    ['sandbox', 'live'], ['live', 'sandbox'], ['sandbox', 'sandbox'], [undefined, 'live']
  ])('rejects %s/%s before any consumer can construct a network client', (credential, endpoint) => {
    expect(validateCommercialEnvironmentPair(credential, endpoint)).toMatchObject({ ok: false })
  })
})

describe('commercial paid invite closed beta profile', () => {
  it('fixes Japan B2C prepaid JPY with no subscription/autotopup and exactly three launch modes', () => {
    expect(COMMERCIAL_LAUNCH_PROFILE).toMatchObject({
      launchStage: 'paid-invite-closed-beta', market: 'japan-domestic',
      customerSegment: 'individual-b2c', currency: 'jpy',
      billingModel: 'one-time-prepaid-credit-usage-debit', subscription: false, autoTopUp: false
    })
    expect(COMMERCIAL_LAUNCH_MODES).toEqual(['listen', 'consecutive', 'simul'])
    expect(hasExactCommercialLaunchModes({ listen: 1, consecutive: 1, simul: 1 })).toBe(true)
    expect(hasExactCommercialLaunchModes({ listen: 1, consecutive: 1, simul: 1, experimental: 1 })).toBe(false)
  })
})
