export type EditionName = 'personal' | 'commercial'

export interface EditionProviderBootstrap {
  directProviderForbidden: boolean
  cloudAvailabilitySource: (() => boolean) | null
  cloudAvailable: () => boolean
  usePersonalCloudMonitor: boolean
}

/** S54: edition identity, not runtime-config success, owns provider isolation. */
export function commercialProviderBootstrap(
  edition: EditionName,
  relayAvailable: (() => boolean) | null
): EditionProviderBootstrap {
  if (edition === 'commercial') {
    const cloudAvailable = (): boolean => relayAvailable?.() === true
    return {
      directProviderForbidden: true,
      cloudAvailabilitySource: cloudAvailable,
      cloudAvailable,
      usePersonalCloudMonitor: false
    }
  }
  return {
    directProviderForbidden: false,
    cloudAvailabilitySource: null,
    cloudAvailable: () => false,
    usePersonalCloudMonitor: true
  }
}
