import release from '@shared/generated/ninjaMicRelease.json'

export const NINJAMIC_RELEASE = Object.freeze(release)
export const NINJAMIC_BUNDLE_ID = NINJAMIC_RELEASE.bundleId
export const NINJAMIC_LEGACY_BUNDLE_IDS = [
  'jp.ninja.ninjamic'
] as const

export type NinjaMicBundleState = 'absent' | 'current' | 'legacy' | 'foreign'
export type NinjaMicInstallAction = 'none' | 'install' | 'update' | 'migrate' | 'repair' | 'block'
export type NinjaMicInstalledBundle = Readonly<{ bundleId: string; build: string; version: string }>

export function isExpectedNinjaMicBundle(installed: NinjaMicInstalledBundle | null): boolean {
  return installed?.bundleId === NINJAMIC_RELEASE.bundleId &&
    installed.build === NINJAMIC_RELEASE.build && installed.version === NINJAMIC_RELEASE.version
}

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
  installed: NinjaMicInstalledBundle | null
  ninjaMicDevicePresent: boolean
  fallbackDevicePresent: boolean
}): NinjaMicInstallAction {
  const knownOld = input.installed?.build === '1' && input.installed.version === '0.1.0'
  switch (classifyNinjaMicBundleId(input.installed?.bundleId ?? null)) {
    case 'foreign':
      return 'block'
    case 'legacy':
      return knownOld ? 'migrate' : 'block'
    case 'current':
      if (isExpectedNinjaMicBundle(input.installed)) return input.ninjaMicDevicePresent ? 'none' : 'repair'
      if (knownOld || (input.installed?.build === '2' && input.installed.version === '0.1.1') ||
          (input.installed?.build === '3' && input.installed.version === '0.1.2')) return 'update'
      return 'block'
    case 'absent':
      return input.fallbackDevicePresent ? 'none' : 'install'
  }
}
