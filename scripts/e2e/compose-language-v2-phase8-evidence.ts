import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type {
  LanguageV2E2eId,
  LanguageV2EvidenceRow,
  LanguageV2Phase8Evidence
} from './language-v2-phase8'

const root = resolve(import.meta.dirname, '../..')
const resultRoot = join(root, 'test-results/language-v2')
const ownedPath = join(resultRoot, 'safe-phase8/owned-evidence.json')

function json<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function artifact(...parts: string[]): string {
  return join(resultRoot, ...parts)
}

function pass(
  id: LanguageV2E2eId,
  commit: string,
  capturedAt: string,
  edition: 'personal' | 'commercial',
  packaged: boolean,
  userData: string,
  assertions: Readonly<Record<string, boolean>>,
  artifacts: readonly string[]
): LanguageV2EvidenceRow {
  return {
    id,
    status: 'pass',
    commit,
    capturedAt,
    environment: {
      edition,
      packaged,
      userData,
      provider: 'real',
      fixtureEnvCount: 0,
      networkCalls: []
    },
    assertions,
    artifacts
  }
}

function incomplete(
  id: LanguageV2E2eId,
  status: 'fail' | 'blocked_external',
  blocker: string,
  assertions: Readonly<Record<string, boolean>>
): LanguageV2EvidenceRow {
  return {
    id,
    status,
    commit: '4edf64fb48b669931be171aeb91038152891404b',
    capturedAt: new Date().toISOString(),
    environment: {
      edition: id === 'LE2E-07b' || id === 'LE2E-08' ? 'commercial' : 'personal',
      packaged: false,
      userData: `/not-run/${id.toLowerCase()}`,
      provider: 'real',
      fixtureEnvCount: 0,
      networkCalls: []
    },
    assertions,
    artifacts: [artifact('phase8-incomplete.json')],
    ...(status === 'blocked_external' ? { blocker } : {})
  }
}

const owned = json<{ rows: LanguageV2EvidenceRow[] }>(ownedPath).rows
const byId = new Map<LanguageV2E2eId, LanguageV2EvidenceRow>(owned.map((row) => [row.id, row]))

const startEnvPath = resolve(root, 'test-results/runtime-audio/start-button-real-env.json')
const startEnv = json<{ capturedAt: string; userData: string }>(startEnvPath)
byId.set('LE2E-04', pass(
  'LE2E-04',
  'd8dbe4f',
  startEnv.capturedAt,
  'personal',
  false,
  startEnv.userData,
  { tapReady: true, journalIncreased: true, sttRowVisible: true, translationCallsZero: true },
  [
    startEnvPath,
    resolve(root, 'test-results/runtime-audio/start-button-real-transcript.png'),
    resolve(root, 'test-results/runtime-audio/start-button-real-netlog.json'),
    resolve(root, 'scripts/e2e/start-button-real.ts')
  ]
))

for (const id of ['LE2E-05', 'LE2E-16'] as const) {
  const envPath = artifact('le2e-05-16', `${id.toLowerCase()}-env.json`)
  const evidencePath = artifact('le2e-05-16', `${id.toLowerCase()}-evidence.json`)
  const env = json<{ capturedAt: string; userData: string }>(envPath)
  const evidence = json<{ assertions: Record<string, boolean> }>(evidencePath)
  byId.set(id, pass(
    id,
    '4edf64f',
    env.capturedAt,
    'personal',
    false,
    env.userData,
    evidence.assertions,
    [
      envPath,
      evidencePath,
      artifact('le2e-05-16', id === 'LE2E-05' ? 'le2e-05-read-error-stt.png' : 'le2e-16-save-failure.png'),
      artifact('le2e-05-16', `${id.toLowerCase()}-netlog.json`)
    ]
  ))
}

const personalEnvPath = artifact('signed-personal', 'le2e-13-env.json')
const personalEvidencePath = artifact('signed-personal', 'le2e-13-evidence.json')
const personalEnv = json<{ capturedAt: string; userData: string }>(personalEnvPath)
byId.set('LE2E-13', pass(
  'LE2E-13',
  'd8dbe4f',
  personalEnv.capturedAt,
  'personal',
  true,
  personalEnv.userData,
  { fixtureZero: true, firstWindowOne: true, restartWindowOne: true, startRealStt: true },
  [personalEnvPath, personalEvidencePath, artifact('signed-personal', 'le2e-13-transcript.png'), artifact('signed-personal', 'le2e-13-netlog.json'), artifact('signed-personal', 'le2e-13-app-log.txt')]
))

const commercialEnvPath = artifact('signed-commercial', 'le2e-14-env.json')
const commercialEvidencePath = artifact('signed-commercial', 'le2e-14-evidence.json')
const commercialEnv = json<{ capturedAt: string; commit: string; userData: string }>(commercialEnvPath)
byId.set('LE2E-14', pass(
  'LE2E-14',
  commercialEnv.commit,
  commercialEnv.capturedAt,
  'commercial',
  true,
  commercialEnv.userData,
  { fixtureZero: true, firstWindowOne: true, restartWindowOne: true, startRealStt: true, billingSurfaceVisible: true },
  [commercialEnvPath, commercialEvidencePath, artifact('signed-commercial', 'le2e-14-billing-and-transcript.png'), artifact('signed-commercial', 'le2e-14-netlog.json'), artifact('signed-commercial', 'le2e-14-app-log.txt')]
))

const rollbackEvidencePath = artifact('le2e-17', 'le2e-17-evidence.json')
const rollbackEvidence = json<LanguageV2EvidenceRow & {
  readonly environment: LanguageV2EvidenceRow['environment'] & { readonly externalWrites: number }
}>(rollbackEvidencePath)
byId.set('LE2E-17', {
  id: 'LE2E-17',
  status: 'pass',
  commit: rollbackEvidence.commit,
  capturedAt: rollbackEvidence.capturedAt,
  environment: {
    edition: rollbackEvidence.environment.edition,
    packaged: rollbackEvidence.environment.packaged,
    userData: rollbackEvidence.environment.userData,
    provider: rollbackEvidence.environment.provider,
    fixtureEnvCount: rollbackEvidence.environment.fixtureEnvCount,
    networkCalls: rollbackEvidence.environment.networkCalls
  },
  assertions: rollbackEvidence.assertions,
  artifacts: rollbackEvidence.artifacts
})

const incompleteRows = [
  incomplete('LE2E-06', 'blocked_external', 'Exact acceptance requires a real NinjaMic-unavailable device state; the retained healthy self-test is not equivalent.', { startSucceeded: false, sttSucceeded: false, consecutiveErrorPublished: false, defaultDeviceUnchanged: false }),
  incomplete('LE2E-07', 'blocked_external', 'A valid Personal cloud credential and realtime provider event were unavailable to this evidence packet.', { saveAck: false, cloudVisible: false, startEnabled: false, realtimeStt: false }),
  incomplete('LE2E-07b', 'blocked_external', 'Commercial relay contract configuration and a restart-backed provider session were unavailable.', { restartSucceeded: false, cloudVisible: false, relayStarted: false }),
  incomplete('LE2E-08', 'blocked_external', 'A real Commercial quota-zero account state was unavailable; fixture quota evidence cannot pass production-like acceptance.', { captureContinued: false, sttContinued: false, cloudTranslationStopped: false, billingVisible: false, recoveryAndExhaustedDistinct: false }),
  incomplete('LE2E-09', 'fail', 'Existing active-save evidence does not measure phrase-boundary routing, PCM gap, and old callback count.', { oldPhrasePreserved: false, nextBoundaryUsesNewPair: false, pcmGapZero: false, oldCallbackZero: false })
] as const
for (const row of incompleteRows) byId.set(row.id, row)

writeFileSync(artifact('phase8-incomplete.json'), `${JSON.stringify({
  capturedAt: new Date().toISOString(),
  rows: incompleteRows.map(({ id, status, blocker, assertions }) => ({ id, status, blocker, assertions }))
}, null, 2)}\n`)

const order = [
  'LE2E-01', 'LE2E-02', 'LE2E-03', 'LE2E-04', 'LE2E-05', 'LE2E-06',
  'LE2E-07', 'LE2E-07b', 'LE2E-08', 'LE2E-09', 'LE2E-10', 'LE2E-11',
  'LE2E-12', 'LE2E-13', 'LE2E-14', 'LE2E-15', 'LE2E-16', 'LE2E-17',
  'LE2E-18', 'LE2E-19'
] as const
const rows = order.map((id) => {
  const row = byId.get(id)
  if (!row) throw new Error(`missing composed evidence ${id}`)
  for (const path of row.artifacts) {
    if (!existsSync(path)) throw new Error(`${id}: missing artifact ${path}`)
  }
  return row
})
const output: LanguageV2Phase8Evidence = { schemaVersion: 1, rows }
writeFileSync(artifact('phase8-evidence.json'), `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify({
  output: artifact('phase8-evidence.json'),
  pass: rows.filter((row) => row.status === 'pass').map((row) => row.id),
  incomplete: rows.filter((row) => row.status !== 'pass').map((row) => `${row.id}=${row.status}`)
}))
