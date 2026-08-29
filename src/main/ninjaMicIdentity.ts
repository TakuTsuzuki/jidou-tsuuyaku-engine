export const NINJAMIC_BUNDLE_ID = 'com.takutsuzuki.ninjamic'
export const NINJAMIC_LEGACY_BUNDLE_IDS = [
  'jp.epistra.ninjamic',
  'jp.ninja.ninjamic'
] as const

export type NinjaMicBundleState = 'absent' | 'current' | 'legacy' | 'foreign'
export type NinjaMicInstallAction = 'none' | 'install' | 'migrate' | 'repair' | 'block'

export function classifyNinjaMicBundleId(bundleId: string | null): NinjaMicBundleState {
  if (bundleId === null) return 'absent'
  if (bundleId === NINJAMIC_BUNDLE_ID) return 'current'
  if ((NINJAMIC_LEGACY_BUNDLE_IDS as readonly string[]).includes(bundleId)) return 'legacy'
  return 'foreign'
}

/**
 * The exact NinjaMic bundle path is owner-controlled. A foreign bundle at that path is never
 * overwritten. BlackHole remains a supported user-installed fallback when NinjaMic is absent.
 */
export function planNinjaMicInstall(input: {
  bundleId: string | null
  ninjaMicDevicePresent: boolean
  fallbackDevicePresent: boolean
}): NinjaMicInstallAction {
  switch (classifyNinjaMicBundleId(input.bundleId)) {
    case 'foreign':
      return 'block'
    case 'legacy':
      return 'migrate'
    case 'current':
      return input.ninjaMicDevicePresent ? 'none' : 'repair'
    case 'absent':
      return input.fallbackDevicePresent ? 'none' : 'install'
  }
}
