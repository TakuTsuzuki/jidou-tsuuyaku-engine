#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXPECTED_NEGATIVE_CASES = Object.freeze([
  'missing-trailing-slash',
  'base-path-substitution',
  'wrong-profile-prefix',
  'overwrite-existing-object',
  'read-only-credential',
  'ambient-credential',
  'missing-app-entitlements-descriptor',
  'app-entitlements-byte-drift',
  'each-required-entitlement-missing-false-or-wrong-type',
  'extra-app-entitlement',
  'wrong-signing-profile',
  'missing-runtime-flag-or-secure-timestamp',
  'wrong-team-or-designated-requirement',
  'nested-signature-or-inherit-entitlements-mismatch',
  'microphone-usage-description-missing-nonstring-or-empty'
])
const PROFILES = Object.freeze({
  personal: Object.freeze({ releaseProfile: 'personal-invite', artifactId: 'personalDmg' }),
  commercialSandbox: Object.freeze({ releaseProfile: 'initial', artifactId: 'commercialSandboxDmg' }),
  commercialLive: Object.freeze({ releaseProfile: 'commercial-live-initial', artifactId: 'commercialLiveDmg' }),
  commercial100: Object.freeze({ releaseProfile: 'commercial-100', artifactId: 'commercial100Dmg' })
})

function reject(message) {
  process.stderr.write(`artifact factory fixture rejected: ${message}\n`)
  process.exit(64)
}

// Developer entrypoint: execute both catalog-owned profiles with the same
// closed invocation that the root release controller supplies. Keeping this
// expansion here prevents package.json from becoming a second argument SSOT.
if (process.argv.length === 2) {
  for (const [domain, profile] of Object.entries(PROFILES)) {
    const args = [
      fileURLToPath(import.meta.url),
      '--domain', domain,
      '--credential-broker', 'mock',
      '--artifact-store-uri', 'https://fixture.invalid/ninjamic/releases/',
      '--store-key-policy', 'content-addressed-v0.3-profile-artifact-sha256',
      '--release-profile', profile.releaseProfile,
      '--artifact-id', profile.artifactId,
      '--external-publish-count', '0',
      ...EXPECTED_NEGATIVE_CASES.flatMap((negativeCase) => ['--negative-case', negativeCase])
    ]
    const completed = spawnSync(process.execPath, args, {
      cwd: root,
      env: process.env,
      encoding: 'utf8'
    })
    process.stdout.write(completed.stdout ?? '')
    process.stderr.write(completed.stderr ?? '')
    if (completed.status !== 0) process.exit(completed.status ?? 1)
  }
  process.exit(0)
}

const values = new Map()
const negativeCases = []
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  const value = process.argv[index + 1]
  if (!key?.startsWith('--') || value === undefined || value.startsWith('--')) reject('closed argument shape mismatch')
  if (key === '--negative-case') negativeCases.push(value)
  else {
    if (values.has(key)) reject(`duplicate ${key}`)
    values.set(key, value)
  }
}
const expectedKeys = [
  '--domain', '--credential-broker', '--artifact-store-uri', '--store-key-policy',
  '--release-profile', '--artifact-id', '--external-publish-count'
].sort()
if (JSON.stringify([...values.keys()].sort()) !== JSON.stringify(expectedKeys)) reject('argument set mismatch')
const domain = values.get('--domain')
const profile = PROFILES[domain]
if (!profile || values.get('--credential-broker') !== 'mock' ||
  values.get('--artifact-store-uri') !== 'https://fixture.invalid/ninjamic/releases/' ||
  values.get('--store-key-policy') !== 'content-addressed-v0.3-profile-artifact-sha256' ||
  values.get('--release-profile') !== profile.releaseProfile || values.get('--artifact-id') !== profile.artifactId ||
  values.get('--external-publish-count') !== '0' ||
  JSON.stringify([...new Set(negativeCases)].sort()) !== JSON.stringify([...EXPECTED_NEGATIVE_CASES].sort()) ||
  negativeCases.length !== EXPECTED_NEGATIVE_CASES.length) reject('fixture profile/policy/negative matrix mismatch')

// The fixture runner never inherits credential material. FD3 peers and every
// generated signing/notary/store artifact are created by the disposable test.
const environment = { ...process.env, JIDO_ARTIFACT_FIXTURE_COMMAND_DOMAIN: domain }
for (const name of [
  'APPLE_ID', 'APPLE_ID_PASSWORD', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID',
  'CSC_LINK', 'CSC_KEY_PASSWORD', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS'
]) delete environment[name]
const completed = spawnSync(process.execPath, [
  resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', 'tests/artifactFactory.test.ts', '--reporter=dot'
], { cwd: root, env: environment, encoding: 'utf8' })
process.stdout.write(completed.stdout ?? '')
process.stderr.write(completed.stderr ?? '')
if (completed.status !== 0) process.exit(completed.status ?? 1)
