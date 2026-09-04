export type EditionName = 'personal' | 'commercial'

export interface EditionProviderBootstrap {
  directProviderForbidden: boolean
  cloudAvailabilitySource: (() => boolean) | null
  cloudAvailable: () => boolean
  usePersonalCloudMonitor: boolean
}

/** UI preview uses an injected effect-zero relay even without runtime secrets. */
export function shouldAttachCommercialRelay(
  configured: boolean,
  uiPreviewFixture: boolean
): boolean {
  return configured || uiPreviewFixture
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
