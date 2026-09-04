import { describe, expect, it, vi } from 'vitest'
import {
  logoutCommercialResources,
  preserveAcceptedAccountDeletion,
  requestCommercialAccountDeletion
} from '../../src/main/commercial/edition'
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
      onAccountInvalidated: () => { order.push('account-invalidated') },
      releaseAdmission: () => { order.push('auth-released') }
    })
    expect(result).toEqual({ ok: true, value: undefined })
    expect(order).toEqual([
      'auth-sealed',
      'purchase-sealed',
      'relay-drained',
      'auth-tombstone',
      'account-invalidated',
      'auth-released'
    ])
  })

  it('relay cleanup receiptを確認できない間はsigned-out tombstoneを先取りしない', async () => {
    const commit = vi.fn(() => ({ ok: true as const, value: undefined }))
    const invalidated = vi.fn()
    const release = vi.fn()
    await expect(logoutCommercialResources({
      sealAdmission: vi.fn(),
      disposePurchase: vi.fn(),
      stopRelay: async () => { throw new Error('relay drain failed') },
      commitLogout: commit,
      onAccountInvalidated: invalidated,
      releaseAdmission: release
    })).resolves.toEqual({ ok: false, code: 'server_unavailable' })
    expect(commit).not.toHaveBeenCalled()
    expect(invalidated).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
  })

  it('meeting/relay hangは単一deadlineで戻り、tombstoneはcleanup再試行まで保留する', async () => {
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
    expect(commit).not.toHaveBeenCalled()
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

  it('未完了meeting resultを保ってlogoutを停める', async () => {
    const commit = vi.fn(() => ({ ok: true as const, value: undefined }))
    const outcome = {
      kind: 'incomplete' as const,
      issues: [{ stage: 'remote-flush' as const, kind: 'timeout' as const, reason: 'provider-terminal-timeout' }]
    }
    await expect(logoutCommercialResources({
      sealAdmission: vi.fn(),
      disposePurchase: vi.fn(),
      stopActiveMeeting: async () => outcome,
      stopRelay: async () => undefined,
      commitLogout: commit,
      releaseAdmission: vi.fn()
    })).resolves.toEqual({ ok: false, code: 'server_unavailable', meetingOutcome: outcome })
    expect(commit).not.toHaveBeenCalled()
  })

  it('preserves an accepted account deletion and its deadline when local cleanup degrades', async () => {
    const accepted = {
      ok: true as const,
      value: {
        requestId: '00000000-0000-4000-8000-000000000003',
        state: 'pending' as const,
        cancelUntil: '2026-09-05T00:00:00Z',
        purgeDueAt: '2026-09-28T00:00:00Z',
        externalBlocker: 'AUTH_IDENTITY_DELETE_RECEIPT_REQUIRED'
      }
    }
    const meetingOutcome = {
      kind: 'incomplete' as const,
      issues: [{ stage: 'remote-close' as const, kind: 'timeout' as const, reason: 'provider-timeout' }]
    }

    expect(preserveAcceptedAccountDeletion(accepted, {
      ok: false,
      code: 'server_unavailable',
      meetingOutcome
    })).toEqual({
      ok: true,
      value: {
        ...accepted.value,
        localCleanupWarning: { code: 'local_cleanup_incomplete', meetingOutcome }
      }
    })
  })

  it('does not run local logout before the server accepts account deletion', async () => {
    const logout = vi.fn()
    await expect(requestCommercialAccountDeletion({
      request: vi.fn().mockResolvedValue({ ok: false, code: 'bad_request' }),
      logout
    }, 'wrong-confirmation')).resolves.toEqual({ ok: false, code: 'bad_request' })
    expect(logout).not.toHaveBeenCalled()
  })

  it('keeps the server receipt authoritative across degraded logout cleanup', async () => {
    const accepted = {
      ok: true as const,
      value: {
        requestId: '00000000-0000-4000-8000-000000000004',
        state: 'pending' as const,
        cancelUntil: '2026-09-06T00:00:00Z',
        purgeDueAt: '2026-09-29T00:00:00Z',
        externalBlocker: 'AUTH_IDENTITY_DELETE_RECEIPT_REQUIRED'
      }
    }
    await expect(requestCommercialAccountDeletion({
      request: vi.fn().mockResolvedValue(accepted),
      logout: vi.fn().mockResolvedValue({ ok: false, code: 'server_unavailable' })
    }, 'delete-account')).resolves.toEqual({
      ok: true,
      value: {
        ...accepted.value,
        localCleanupWarning: { code: 'local_cleanup_incomplete' }
      }
    })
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
