import { describe, expect, it } from 'vitest'
import {
  NINJAMIC_BUNDLE_ID,
  NINJAMIC_LEGACY_BUNDLE_IDS,
  classifyNinjaMicBundleId,
  planNinjaMicInstall
} from '../src/main/ninjaMicIdentity'

describe('S6-1 NinjaMic permanent identity migration', () => {
  it('uses the owner-controlled permanent identity and keeps old IDs as migration aliases only', () => {
    expect(NINJAMIC_BUNDLE_ID).toBe('com.takutsuzuki.ninjamic')
    expect(NINJAMIC_LEGACY_BUNDLE_IDS).toEqual([
      'jp.epistra.ninjamic',
      'jp.ninja.ninjamic'
    ])
    expect(classifyNinjaMicBundleId(NINJAMIC_BUNDLE_ID)).toBe('current')
    for (const legacy of NINJAMIC_LEGACY_BUNDLE_IDS) {
      expect(classifyNinjaMicBundleId(legacy)).toBe('legacy')
    }
  })

  it.each([
    [{ bundleId: NINJAMIC_BUNDLE_ID, ninjaMicDevicePresent: true, fallbackDevicePresent: false }, 'none'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, ninjaMicDevicePresent: false, fallbackDevicePresent: false }, 'repair'],
    [{ bundleId: 'jp.epistra.ninjamic', ninjaMicDevicePresent: true, fallbackDevicePresent: false }, 'migrate'],
    [{ bundleId: 'jp.ninja.ninjamic', ninjaMicDevicePresent: false, fallbackDevicePresent: false }, 'migrate'],
    [{ bundleId: null, ninjaMicDevicePresent: false, fallbackDevicePresent: true }, 'none'],
    [{ bundleId: null, ninjaMicDevicePresent: false, fallbackDevicePresent: false }, 'install'],
    [{ bundleId: 'com.someone.else', ninjaMicDevicePresent: false, fallbackDevicePresent: false }, 'block']
  ] as const)('plans every identity/device branch %#', (input, expected) => {
    expect(planNinjaMicInstall(input)).toBe(expected)
  })
})
