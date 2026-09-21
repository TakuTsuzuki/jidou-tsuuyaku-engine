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
      // Each entry is a build this release is allowed to replace, and stays in
      // step with the driver's own `check-install-target.sh`. 4/0.1.3 published
      // the HAL full mix by overwriting, so a meeting app that only reads the
      // virtual mic erased the interpreted speech (2026-09-18 field failure).
      // 6/0.1.5 declared NinjaMic eligible as default output and lost the
      // interpreted speech to a full-duplex reader context (2026-09-19 field
      // failure); it also predates the input-eligibility lease (`nmil`).
      if (knownOld || (input.installed?.build === '2' && input.installed.version === '0.1.1') ||
          (input.installed?.build === '3' && input.installed.version === '0.1.2') ||
          (input.installed?.build === '4' && input.installed.version === '0.1.3') ||
          (input.installed?.build === '5' && input.installed.version === '0.1.4') ||
          (input.installed?.build === '6' && input.installed.version === '0.1.5') ||
          // 7/0.1.6 could leave a late-joining reader silent (2026-09-19) and lacks the
          // diagnostics that 0.1.7 adds to prove it.
          (input.installed?.build === '7' && input.installed.version === '0.1.6') ||
          // 8/0.1.7 reports a 5th writer context as success while dropping its audio, and
          // can hand a region over under a live write (audit 2026-09-20; 0.1.8 fixes both).
          (input.installed?.build === '8' && input.installed.version === '0.1.7') ||
          // 9/0.1.8 closes device I/O when the interpreter process exits while a recorder
          // keeps reading (real-HAL soak 2026-09-20); 0.1.9 keeps the device open.
          (input.installed?.build === '9' && input.installed.version === '0.1.8')) return 'update'
      return 'block'
    case 'absent':
      return input.fallbackDevicePresent ? 'none' : 'install'
  }
}
