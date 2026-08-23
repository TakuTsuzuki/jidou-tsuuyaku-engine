import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

export const LANGUAGE_V2_E2E_IDS = [
  'LE2E-01', 'LE2E-02', 'LE2E-03', 'LE2E-04', 'LE2E-05', 'LE2E-06',
  'LE2E-07', 'LE2E-07b', 'LE2E-08', 'LE2E-09', 'LE2E-10', 'LE2E-11',
  'LE2E-12', 'LE2E-13', 'LE2E-14', 'LE2E-15', 'LE2E-16', 'LE2E-17',
  'LE2E-18', 'LE2E-19'
] as const

export type LanguageV2E2eId = typeof LANGUAGE_V2_E2E_IDS[number]
export type LanguageV2EvidenceStatus = 'pass' | 'fail' | 'blocked_external'

export interface LanguageV2EvidenceRow {
  readonly id: LanguageV2E2eId
  readonly status: LanguageV2EvidenceStatus
  readonly commit: string
  readonly capturedAt: string
  readonly environment: {
    readonly edition: 'personal' | 'commercial' | 'both'
    readonly packaged: boolean
    readonly userData: string
    readonly provider: 'real' | 'mock' | 'not_applicable'
    readonly fixtureEnvCount: number
    readonly networkCalls: readonly string[]
  }
  readonly assertions: Readonly<Record<string, boolean>>
  readonly artifacts: readonly string[]
  readonly blocker?: string
}

export interface LanguageV2Phase8Evidence {
  readonly schemaVersion: 1
  readonly rows: readonly LanguageV2EvidenceRow[]
}

const REAL_ONLY = new Set<LanguageV2E2eId>([
  'LE2E-04', 'LE2E-06', 'LE2E-07', 'LE2E-07b', 'LE2E-13', 'LE2E-14'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function validateLanguageV2Phase8Evidence(raw: unknown): readonly string[] {
  const errors: string[] = []
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.rows)) {
    return ['evidence must be {schemaVersion:1,rows:[]}']
  }

  const rows = raw.rows as unknown[]
  const expected = new Set<string>(LANGUAGE_V2_E2E_IDS)
  const seen = new Set<string>()
  for (const [index, value] of rows.entries()) {
    const prefix = `rows[${index}]`
    if (!isRecord(value) || typeof value.id !== 'string') {
      errors.push(`${prefix}: id is required`)
      continue
    }
    const id = value.id
    if (!expected.has(id)) errors.push(`${prefix}: unknown id ${id}`)
    if (seen.has(id)) errors.push(`${prefix}: duplicate id ${id}`)
    seen.add(id)
    if (!['pass', 'fail', 'blocked_external'].includes(String(value.status))) {
      errors.push(`${id}: invalid status`)
    }
    if (typeof value.commit !== 'string' || !/^[0-9a-f]{7,40}$/u.test(value.commit)) {
      errors.push(`${id}: commit must be a git hash`)
    }
    if (typeof value.capturedAt !== 'string' || Number.isNaN(Date.parse(value.capturedAt))) {
      errors.push(`${id}: capturedAt must be an ISO timestamp`)
    }
    if (!isRecord(value.environment)) {
      errors.push(`${id}: environment dump is required`)
    } else {
      const environment = value.environment
      if (!['personal', 'commercial', 'both'].includes(String(environment.edition))) {
        errors.push(`${id}: edition is invalid`)
      }
      if (typeof environment.packaged !== 'boolean') errors.push(`${id}: packaged is required`)
      if (typeof environment.userData !== 'string' || environment.userData.length === 0) {
        errors.push(`${id}: userData is required`)
      }
      if (!['real', 'mock', 'not_applicable'].includes(String(environment.provider))) {
        errors.push(`${id}: provider is invalid`)
      }
      if (!Number.isSafeInteger(environment.fixtureEnvCount) || Number(environment.fixtureEnvCount) < 0) {
        errors.push(`${id}: fixtureEnvCount must be a non-negative integer`)
      }
      if (!Array.isArray(environment.networkCalls)) errors.push(`${id}: networkCalls must be an array`)
      if (value.status === 'pass' && REAL_ONLY.has(id as LanguageV2E2eId)) {
        if (environment.provider !== 'real') errors.push(`${id}: real provider evidence is required`)
        if (environment.fixtureEnvCount !== 0) errors.push(`${id}: fixture-backed pass is forbidden`)
      }
    }
    if (!isRecord(value.assertions) || Object.keys(value.assertions).length === 0) {
      errors.push(`${id}: assertions are required`)
    } else if (value.status === 'pass') {
      for (const [name, passed] of Object.entries(value.assertions)) {
        if (passed !== true) errors.push(`${id}: passing row has false assertion ${name}`)
      }
    }
    if (!Array.isArray(value.artifacts) || value.artifacts.length === 0) {
      errors.push(`${id}: at least one artifact is required`)
    }
    if (value.status === 'blocked_external' && (typeof value.blocker !== 'string' || value.blocker.length === 0)) {
      errors.push(`${id}: blocked_external requires blocker`)
    }
  }

  for (const id of LANGUAGE_V2_E2E_IDS) {
    if (!seen.has(id)) errors.push(`missing ${id}`)
  }
  return errors
}

function main(): void {
  const evidencePath = resolve(
    process.argv[2] ?? 'test-results/language-v2/phase8-evidence.json'
  )
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(evidencePath, 'utf8'))
  } catch (error) {
    throw new Error(`cannot read Phase 8 evidence ${evidencePath}: ${String(error)}`)
  }
  const errors = validateLanguageV2Phase8Evidence(raw)
  if (errors.length > 0) throw new Error(`Phase 8 evidence invalid:\n- ${errors.join('\n- ')}`)
  const evidence = raw as unknown as LanguageV2Phase8Evidence
  const incomplete = evidence.rows.filter((row) => row.status !== 'pass')
  if (incomplete.length > 0) {
    throw new Error(`Phase 8 is not complete: ${incomplete.map((row) => `${row.id}=${row.status}`).join(', ')}`)
  }
  console.log(JSON.stringify({ ok: true, rows: evidence.rows.length, fixtureBackedRealPasses: 0 }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
