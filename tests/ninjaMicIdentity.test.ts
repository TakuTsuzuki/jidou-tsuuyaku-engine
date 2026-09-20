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
      'jp.ninja.ninjamic'
    ])
    expect(classifyNinjaMicBundleId(NINJAMIC_BUNDLE_ID)).toBe('current')
    for (const legacy of NINJAMIC_LEGACY_BUNDLE_IDS) {
      expect(classifyNinjaMicBundleId(legacy)).toBe('legacy')
    }
  })

  it.each([
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '10', version: '0.1.9' }, true, 'none'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '10', version: '0.1.9' }, false, 'repair'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '9', version: '0.1.8' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '9', version: '0.1.8' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '8', version: '0.1.7' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '8', version: '0.1.7' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '7', version: '0.1.6' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '7', version: '0.1.6' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '6', version: '0.1.5' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '6', version: '0.1.5' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '5', version: '0.1.4' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '5', version: '0.1.4' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '4', version: '0.1.3' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '4', version: '0.1.3' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '3', version: '0.1.2' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '3', version: '0.1.2' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '2', version: '0.1.1' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '2', version: '0.1.1' }, false, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '1', version: '0.1.0' }, true, 'update'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '1', version: '0.1.0' }, false, 'update'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '1', version: '0.1.0' }, true, 'migrate'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '1', version: '0.1.0' }, false, 'migrate'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '11', version: '0.1.10' }, true, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '11', version: '0.1.10' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '7', version: '0.1.5' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '6', version: '0.1.6' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '6', version: '0.1.4' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '5', version: '0.1.5' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '2', version: '0.1.0' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '3', version: '0.1.1' }, false, 'block'],
    [{ bundleId: NINJAMIC_BUNDLE_ID, build: '', version: '0.1.1' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '2', version: '0.1.1' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '3', version: '0.1.2' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '4', version: '0.1.3' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '6', version: '0.1.5' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '7', version: '0.1.6' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '8', version: '0.1.7' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '9', version: '0.1.8' }, false, 'block'],
    [{ bundleId: 'jp.ninja.ninjamic', build: '10', version: '0.1.9' }, false, 'block'],
    [{ bundleId: 'com.someone.else', build: '1', version: '0.1.0' }, false, 'block'],
    [{ bundleId: '<unreadable>', build: '', version: '' }, false, 'block'],
    [null, false, 'install']
  ] as const)('plans a complete identity/version tuple without downgrading %#', (installed, present, expected) => {
    expect(planNinjaMicInstall({ installed, ninjaMicDevicePresent: present, fallbackDevicePresent: false })).toBe(expected)
  })

  it('preserves a user-installed fallback only when NinjaMic is absent', () => {
    expect(planNinjaMicInstall({ installed: null, ninjaMicDevicePresent: false, fallbackDevicePresent: true })).toBe('none')
  })
})
