import type { CommercialRuntimeConfig } from '../../src/main/commercial/config'

/** Public, inert metadata for coordinator tests; no credential or network authority is loaded. */
export function fakeCommercialRuntimeConfig(overrides: Partial<CommercialRuntimeConfig> = {}): CommercialRuntimeConfig {
  return {
    releaseTargetId: 'commercial-100',
    dependencyReleaseTargetId: 'commercial-staging-initial',
    contractId: 'Commercial100',
    environmentAuthorityPointer: 'local-staging-authority#/commercialStaging',
    apiUrl: 'https://api.example',
    supabaseUrl: 'https://project.supabase.example',
    supabaseAnonKey: 'anon-key',
    environment: 'staging',
    credentialIssuerId: 'fixture',
    accountRef: 'fixture',
    credentialMetadataSha256: '0'.repeat(64),
    endpointMetadataSha256: '0'.repeat(64),
    relayOrigins: [],
    ...overrides
  }
}
