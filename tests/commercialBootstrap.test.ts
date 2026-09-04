import { describe, expect, it, vi } from 'vitest'
import {
  commercialProviderBootstrap,
  shouldAttachCommercialRelay,
  type EditionName
} from '../src/main/editionProviderBootstrap'

describe('S54 Commercial provider bootstrap fail-closed', () => {
  it.each(['commercial'] satisfies EditionName[])('runtime config欠落でもPersonal直結へ縮退しない', (edition) => {
    const policy = commercialProviderBootstrap(edition, null)
    expect(policy.directProviderForbidden).toBe(true)
    expect(policy.usePersonalCloudMonitor).toBe(false)
    expect(policy.cloudAvailable()).toBe(false)
  })

  it('Commercial relay availabilityだけをcloud可否へ反映する', () => {
    const relayAvailable = vi.fn(() => true)
    const policy = commercialProviderBootstrap('commercial', relayAvailable)
    expect(policy.cloudAvailable()).toBe(true)
    expect(relayAvailable).toHaveBeenCalledOnce()
  })

  it('PersonalだけがBYOK/cloud monitorを使う', () => {
    const policy = commercialProviderBootstrap('personal', null)
    expect(policy.directProviderForbidden).toBe(false)
    expect(policy.usePersonalCloudMonitor).toBe(true)
    expect(policy.cloudAvailable()).toBe(false)
  })

  it('Commercial UI previewはruntime secretなしでもeffect-zero relay境界を使う', () => {
    expect(shouldAttachCommercialRelay(false, true)).toBe(true)
    expect(shouldAttachCommercialRelay(false, false)).toBe(false)
    expect(shouldAttachCommercialRelay(true, false)).toBe(true)
  })
})
