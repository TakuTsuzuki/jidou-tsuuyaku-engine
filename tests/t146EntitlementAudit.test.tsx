import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useMinutesStudioEntitlement } from '../src/renderer/src/billing/useMinutesStudioEntitlement'
vi.mock('@edition/renderer', () => ({ createEditionBillingGateway: () => ({ kind: 'commercial' }) }))
vi.mock('../src/renderer/src/onedari/host', () => ({ readPaidFacts: () => ({ monthlyActive: false }) }))

describe('T146 audit: Commercial entitlement lifetime', () => {
  it('login after mount never updates entitlement, even after rerender', async () => {
    const auth = vi.fn().mockResolvedValue({ ok: true, value: { signedIn: false, profile: null } })
    window.cockpit = { commercialAuth: auth } as never
    const { result, rerender } = renderHook(useMinutesStudioEntitlement)
    await waitFor(() => expect(auth).toHaveBeenCalledTimes(1))
    auth.mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'pro' } } })
    rerender()
    expect(result.current).toBe(false)
    expect(auth).toHaveBeenCalledTimes(1)
  })
  it('logout after mount leaves paid entitlement enabled', async () => {
    const auth = vi.fn().mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'pro' } } })
    window.cockpit = { commercialAuth: auth } as never
    const { result, rerender } = renderHook(useMinutesStudioEntitlement)
    await waitFor(() => expect(result.current).toBe(true))
    auth.mockResolvedValue({ ok: true, value: { signedIn: false, profile: null } })
    rerender()
    expect(result.current).toBe(true)
    expect(auth).toHaveBeenCalledTimes(1)
  })
})
