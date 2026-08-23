import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  LANGUAGE_V2_E2E_IDS,
  validateLanguageV2Phase8Evidence,
  type LanguageV2EvidenceRow
} from '../scripts/e2e/language-v2-phase8'

function row(id: LanguageV2EvidenceRow['id']): LanguageV2EvidenceRow {
  return {
    id,
    status: 'pass',
    commit: '1234567',
    capturedAt: '2026-08-23T00:00:00.000Z',
    environment: {
      edition: 'personal',
      packaged: true,
      userData: '/tmp/jido-language-v2-e2e',
      provider: 'real',
      fixtureEnvCount: 0,
      networkCalls: []
    },
    assertions: { accepted: true },
    artifacts: ['/tmp/evidence.json']
  }
}

describe('Language Settings V2 Phase 8 evidence gate (LE2E-01..19)', () => {
  it('production-like Start smoke has no fixture injection and checks real mic plus tap artifacts', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../scripts/e2e/start-button-real.ts'), 'utf8')
    expect(source).not.toContain("JIDO_E2E: '1'")
    expect(source).not.toContain('JIDO_LANGUAGE_FIXTURE:')
    expect(source).not.toContain('catalogFixture')
    expect(source).toContain("join(sessionDir, 'audio', 'remote.wav')")
    expect(source).toContain("join(sessionDir, 'audio', 'mic.wav')")
    expect(source).toContain("join(artifacts, 'start-button-real-env.json')")
    expect(source).toContain("join(artifacts, 'start-button-real-netlog.json')")
    expect(source).toContain('--log-net-log=')
    expect(source).toContain('fixtureEnvCount: 0')
  })

  it('keeps the mock cloud credential regression on the V2 header and the three-part fixture gate', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../scripts/e2e/cloud-credential-start.ts'),
      'utf8'
    )
    expect(source).toContain('Non-acceptance mock regression')
    expect(source).toContain("NODE_ENV: 'test'")
    expect(source).toContain("JIDO_E2E: '1'")
    expect(source).toContain('JIDO_LANGUAGE_FIXTURE: JSON.stringify(directCatalog)')
    expect(source).toContain('[data-language-shared-root="header"]')
    expect(source).not.toContain('[data-language-shared-root="setup"]')
    expect(source).not.toContain('completeSetup')
  })

  it('requires the exact matrix including LE2E-07b', () => {
    const rows = LANGUAGE_V2_E2E_IDS.map(row)
    expect(validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })).toEqual([])

    const missing = rows.filter((candidate) => candidate.id !== 'LE2E-07b')
    expect(validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows: missing }))
      .toContain('missing LE2E-07b')
  })

  it.each(['LE2E-04', 'LE2E-06', 'LE2E-07', 'LE2E-07b', 'LE2E-13', 'LE2E-14'] as const)(
    '%s cannot pass with a mock provider or fixture environment',
    (id) => {
      const rows = LANGUAGE_V2_E2E_IDS.map(row).map((candidate) => candidate.id === id
        ? {
            ...candidate,
            environment: { ...candidate.environment, provider: 'mock' as const, fixtureEnvCount: 1 }
          }
        : candidate)
      const errors = validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })
      expect(errors).toContain(`${id}: real provider evidence is required`)
      expect(errors).toContain(`${id}: fixture-backed pass is forbidden`)
    }
  )

  it('does not let blocked_external masquerade as complete evidence', () => {
    const rows = LANGUAGE_V2_E2E_IDS.map(row).map((candidate) => candidate.id === 'LE2E-14'
      ? { ...candidate, status: 'blocked_external' as const, blocker: 'signed Commercial identity unavailable' }
      : candidate)
    expect(validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })).toEqual([])
    expect(rows.some((candidate) => candidate.status !== 'pass')).toBe(true)
  })

  it('requires every passing assertion and an artifact-backed environment dump', () => {
    const rows = LANGUAGE_V2_E2E_IDS.map(row)
    rows[0] = {
      ...rows[0],
      environment: { ...rows[0].environment, userData: '' },
      assertions: { startEnabled: false },
      artifacts: []
    }
    const errors = validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })
    expect(errors).toContain('LE2E-01: userData is required')
    expect(errors).toContain('LE2E-01: passing row has false assertion startEnabled')
    expect(errors).toContain('LE2E-01: at least one artifact is required')
  })
})
