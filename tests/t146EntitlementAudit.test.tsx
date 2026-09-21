import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useMinutesStudioEntitlement } from '../src/renderer/src/billing/useMinutesStudioEntitlement'
vi.mock('@edition/renderer', () => ({ createEditionBillingGateway: () => ({ kind: 'commercial' }) }))
vi.mock('../src/renderer/src/onedari/host', () => ({ readPaidFacts: () => ({ monthlyActive: false }) }))

describe('T146 audit: Commercial entitlement lifetime', () => {
  afterEach(() => { Reflect.deleteProperty(window, 'cockpit') })

  it('S74-5 login after mount refreshes entitlement', async () => {
    const auth = vi.fn().mockResolvedValue({ ok: true, value: { signedIn: false, profile: null } })
    window.cockpit = { commercialAuth: auth } as never
    const { result } = renderHook(useMinutesStudioEntitlement)
    await waitFor(() => expect(auth).toHaveBeenCalledTimes(1))
    auth.mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'pro' } } })
    await act(async () => result.current.refresh())
    await waitFor(() => expect(result.current.enabled).toBe(true))
    expect(auth).toHaveBeenCalledTimes(2)
  })
  it('S74-5 logout after mount removes entitlement', async () => {
    const auth = vi.fn().mockResolvedValue({ ok: true, value: { signedIn: true, profile: { plan: 'pro' } } })
    window.cockpit = { commercialAuth: auth } as never
    const { result } = renderHook(useMinutesStudioEntitlement)
    await waitFor(() => expect(result.current.enabled).toBe(true))
    auth.mockResolvedValue({ ok: true, value: { signedIn: false, profile: null } })
    await act(async () => result.current.refresh())
    await waitFor(() => expect(result.current.enabled).toBe(false))
    expect(auth).toHaveBeenCalledTimes(2)
  })
})
