import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  LANGUAGE_V2_E2E_IDS,
  REQUIRED_ASSERTIONS,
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
    assertions: Object.fromEntries(REQUIRED_ASSERTIONS[id].map((name) => [name, true])),
    artifacts: ['/tmp/evidence.json']
  }
}

describe('Language Settings V2 Phase 8 evidence gate (LE2E-01..19)', () => {
  it('production-like Start smoke checks both recorded lanes and saves content-free run evidence without fixtures', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../scripts/e2e/start-button-real.ts'), 'utf8')
    expect(source).not.toContain("JIDO_E2E: '1'")
    expect(source).not.toContain('JIDO_LANGUAGE_FIXTURE:')
    expect(source).not.toContain('catalogFixture')
    expect(source).toContain("throw new Error('real-audio-refuses-fixture-environment')")
    expect(source).toMatch(/\['remote',\s*'mic'\]\.map\(lane\s*=>/u)
    expect(source).toContain("parseAudioEventLines(readFileSync(join(sessionDir, 'audio.jsonl'), 'utf8'))")
    expect(source).toContain("if (audioIndex.dropped) throw new Error('recorded-audio-index-invalid')")
    expect(source).toContain('foldAudioChunks(audioIndex.events)')
    expect(source).toContain('chunks.filter(chunk => chunk.channel === lane && !chunk.purged)')
    expect(source).toContain('if (!recorded.length || recorded.some(chunk => !chunk.closed)) throw new Error(`recorded-audio-unclosed-${lane}`)')
    expect(source).toContain('recorded.reduce((total, chunk) =>')
    expect(source).toContain('resolve(sessionDir, chunk.path)')
    expect(source).toContain('if (size <= 44) throw new Error(`recorded-audio-missing-${lane}`)')
    expect(source).toContain('cockpit.getStatus()).lastMeetingOutcome?.kind')
    expect(source).toContain("if (outcome !== 'complete') throw new Error('meeting-stop-incomplete')")
    expect(source).toContain('assertCaptureFlow(beforeStop)')
    expect(source).toContain("join(sessionDir, 'segments.jsonl')")
    expect(source).toContain("!containsPlayedPhrase(readFileSync(segmentsPath, 'utf8'))")
    expect(source).toContain("throw new Error('durable-phrase-missing')")
    expect(source).toContain('join(artifacts, `${runId}.json`)')
    expect(source).toContain('report.providerSelection = runtimeEnv.JIDO_STT_ENGINE')
    expect(source).toContain('report.languagePair =')
    expect(source).toContain('writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\\n`, { mode: 0o600 })')
    expect(source).toContain('fixtureEnvCount: 0')
    // This capture/performance report does not replace Phase 8 network evidence.
    // Keep the network evidence requirement on the acceptance validator below.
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

  it.each(['LE2E-01', 'LE2E-02', 'LE2E-03', 'LE2E-05', 'LE2E-08', 'LE2E-09',
    'LE2E-10', 'LE2E-11', 'LE2E-12', 'LE2E-15', 'LE2E-16', 'LE2E-17',
    'LE2E-18', 'LE2E-19'] as const)(
    '%s cannot pass production-like acceptance with a mock provider or fixture environment',
    (id) => {
      const rows = LANGUAGE_V2_E2E_IDS.map(row).map((candidate) => candidate.id === id
        ? {
            ...candidate,
            environment: { ...candidate.environment, provider: 'mock' as const, fixtureEnvCount: 1 }
          }
        : candidate)
      const errors = validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })
      expect(errors).toContain(`${id}: mock-backed pass is forbidden`)
      expect(errors).toContain(`${id}: fixture-backed pass is forbidden`)
    }
  )

  it('requires the plan-defined exact assertions instead of accepting a generic boolean', () => {
    const rows = LANGUAGE_V2_E2E_IDS.map(row).map((candidate) => ({
      ...candidate,
      assertions: { accepted: true }
    }))
    const errors = validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows })
    expect(errors).toContain('LE2E-01: missing assertion selfLanguageJa')
    expect(errors).toContain('LE2E-09: missing assertion pcmGapZero')
    expect(errors).toContain('LE2E-19: missing assertion autoJoinedStt')
  })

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

  it('does not accept a capture report as Phase 8 evidence without network observations', () => {
    const rows = LANGUAGE_V2_E2E_IDS.map(row)
    const { networkCalls: _networkCalls, ...captureEnvironment } = rows[0].environment
    rows[0] = { ...rows[0], environment: captureEnvironment as LanguageV2EvidenceRow['environment'] }
    expect(validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows }))
      .toContain('LE2E-01: networkCalls must be an array')
  })

  it('keeps the committed ledger schema-valid, artifact-backed, and honestly incomplete', () => {
    const ledger = JSON.parse(readFileSync(resolve(
      import.meta.dirname,
      '../test-results/language-v2/phase8-evidence.json'
    ), 'utf8')) as { rows: LanguageV2EvidenceRow[] }
    expect(validateLanguageV2Phase8Evidence({ schemaVersion: 1, rows: ledger.rows })).toEqual([])
    expect(ledger.rows.filter((candidate) => candidate.status === 'pass').map((candidate) => candidate.id))
      .toEqual([
        'LE2E-01', 'LE2E-02', 'LE2E-03', 'LE2E-04', 'LE2E-05', 'LE2E-07',
        'LE2E-10', 'LE2E-11', 'LE2E-12', 'LE2E-13', 'LE2E-14',
        'LE2E-15', 'LE2E-16', 'LE2E-17', 'LE2E-18', 'LE2E-19'
      ])
    expect(ledger.rows.filter((candidate) => candidate.status !== 'pass').map((candidate) => candidate.id))
      .toEqual(['LE2E-06', 'LE2E-07b', 'LE2E-08', 'LE2E-09'])
    for (const candidate of ledger.rows) {
      expect(candidate.artifacts.every((path) => existsSync(path)), candidate.id).toBe(true)
    }
  })
})
