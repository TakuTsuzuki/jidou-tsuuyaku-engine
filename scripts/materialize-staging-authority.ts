import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { resolveCommercialRuntimeConfig } from '../src/main/commercial/config'

// Public configuration only. No network, Keychain, dotenv, or credential discovery.
const { values } = parseArgs({ options: {
  'supabase-url': { type: 'string' }, 'supabase-key': { type: 'string' },
  'relay-url': { type: 'string' }, 'billing-token': { type: 'string' }
} })
const supabaseUrl = values['supabase-url'] ?? process.env.JIDO_COMMERCIAL_SUPABASE_URL
const key = values['supabase-key'] ?? process.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY
const relayUrl = values['relay-url'] ?? process.env.JIDO_COMMERCIAL_RELAY_URL
const token = values['billing-token'] ?? process.env.JIDO_COMMERCIAL_BILLING_APP_TOKEN
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const publicKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 2048) return false
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true
  try {
    const parts = value.split('.')
    return parts.length === 3 && parts.every(p => /^[A-Za-z0-9_-]+$/.test(p)) &&
      JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon'
  } catch { return false }
}
if (!publicKey(key)) throw new Error('Require a public Supabase anon/publishable key')
const common = {
  releaseTargetId: 'commercial-staging-initial', endpointClass: 'staging', stripeMode: 'test',
  apiOrigin: supabaseUrl, supabaseOrigin: supabaseUrl, credentialIssuerId: 'local-staging',
  // Metadata references describe server-side ownership, not credentials or a live approval.
  stripeAccountRef: 'stripe-test', providerCredentialRef: 'staging-relay-managed',
  operatorCredentialRef: 'local-staging', stripeCredentialRef: 'stripe-test-server-only'
}
const rootBytes = JSON.stringify({ status: 'configured', commercialStaging: {
  ...common, dependencyProfileSemanticLabel: 'commercial-staging-initial'
} }, null, 2) + '\n'
const serverBytes = JSON.stringify({ schemaVersion: '1.0.0', ...common,
  supabaseAnonKeySha256: sha256(key), relayOrigins: [relayUrl]
}, null, 2) + '\n'
const env = {
  JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: 'root.json', JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootBytes),
  JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: 'server.json', JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverBytes),
  JIDO_COMMERCIAL_SUPABASE_ANON_KEY: key, JIDO_COMMERCIAL_RELAY_URL: relayUrl,
  JIDO_COMMERCIAL_BILLING_APP_TOKEN: token
}
const config = resolveCommercialRuntimeConfig(env, path => Buffer.from(path === 'root.json' ? rootBytes : serverBytes))
if (config?.environment !== 'staging' || !publicKey(config.billing?.authKey)) {
  throw new Error('Staging rejected: require matching dedicated test billing/Auth, HTTPS relay allowlist and public keys')
}
// Fixed git-ignored location, fresh directory per run; never overwrite an existing authority.
const parent = resolve(__dirname, '../.local/staging-authority')
mkdirSync(parent, { recursive: true, mode: 0o700 })
const output = mkdtempSync(join(parent, 'run-'))
// Chromium writes continuously: keep its profile outside electron-vite's project watch tree.
const userData = join(mkdtempSync(join(tmpdir(), 'jido-staging-')), 'user-data')
env.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH = join(output, 'root.json')
env.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH = join(output, 'server.json')
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'"
const launchEnv = { JIDO_EDITION: 'commercial', ...env }
const files = {
  'root.json': rootBytes, 'server.json': serverBytes,
  'dev.env': Object.entries(launchEnv).map(([name, value]) => `export ${name}=${quote(value!)}`).join('\n') + '\n'
}
for (const [name, value] of Object.entries(files)) writeFileSync(join(output, name), value, { flag: 'wx', mode: 0o600 })
writeFileSync(join(output, 'sha256.json'), JSON.stringify(Object.fromEntries(
  Object.entries(files).map(([name, value]) => [name, sha256(value)])
), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(`Local staging authority: ${output}`)
console.log(`Env names: ${Object.keys(launchEnv).join(', ')}`)
console.log(`From engine/: source ${quote(join(output, 'dev.env'))} && npm run dev -- -- --user-data-dir=${quote(userData)}`)
console.log('Public values are in dev.env only; hashes are in sha256.json. Live sale remains closed.')
