import { createHash } from 'node:crypto'

export const stagingOrigin = 'https://abcdefghijklmnopqrst.supabase.co'
export const stagingRelay = 'https://relay.example.invalid'
export const stagingKey = 'sb_publishable_fixture_public_key'
export const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')
export function stagingAuthorityFixture() {
  const common = {
    releaseTargetId: 'commercial-staging-initial', endpointClass: 'staging', stripeMode: 'test',
    apiOrigin: stagingOrigin, supabaseOrigin: stagingOrigin, credentialIssuerId: 'local-staging',
    stripeAccountRef: 'stripe-test', providerCredentialRef: 'staging-relay-managed',
    operatorCredentialRef: 'local-staging', stripeCredentialRef: 'stripe-test-server-only'
  }
  const root = { status: 'configured', commercialStaging: { ...common, dependencyProfileSemanticLabel: 'commercial-staging-initial' } }
  const server = { schemaVersion: '1.0.0', ...common, supabaseAnonKeySha256: sha256(stagingKey), relayOrigins: [stagingRelay] }
  const token = 'billing_pk_test_' + Buffer.from(JSON.stringify({ version: 1, mode: 'test', appId: 'jido',
    apiUrl: stagingOrigin + '/functions/v1/billing', authUrl: stagingOrigin, authKey: stagingKey })).toString('base64url')
  const env = { JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: '/fixture/root.json', JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: '/fixture/server.json',
    JIDO_COMMERCIAL_SUPABASE_ANON_KEY: stagingKey, JIDO_COMMERCIAL_RELAY_URL: stagingRelay, JIDO_COMMERCIAL_BILLING_APP_TOKEN: token }
  const fixed = () => {
    const rootBytes = Buffer.from(JSON.stringify(root)), serverBytes = Buffer.from(JSON.stringify(server))
    return { env: { ...env, JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootBytes), JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverBytes) },
      read: (path: string) => path === env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH ? rootBytes : serverBytes }
  }
  return { root, server, env, fixed }
}
