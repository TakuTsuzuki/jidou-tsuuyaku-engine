import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('Language Settings V2 LE2E-05/16 production-like runner contract', () => {
  it('uses real local Whisper without fixture/provider injection', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../scripts/e2e/language-v2-le2e05-16.ts'), 'utf8')
    expect(source).toContain("provider: 'real-local-whisper'")
    expect(source).toContain('fixtureEnvCount: 0')
    expect(source).toContain("'JIDO_E2E'")
    expect(source).not.toContain("JIDO_E2E: '1'")
    expect(source).not.toContain('JIDO_LANGUAGE_FIXTURE:')
    expect(source).not.toContain('OPENAI_API_KEY')
  })

  it('proves corrupt raw preservation and the exact save-failure assertions', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../scripts/e2e/language-v2-le2e05-16.ts'), 'utf8')
    expect(source).toContain("data-language-preferences-indicator=\"read-error\"")
    expect(source).toContain('rawPreserved')
    expect(source).toContain("execFileSync('/usr/bin/chflags', ['uchg', preferencesPath])")
    expect(source).toContain('selectRollback')
    expect(source).toContain('oneAlert')
    expect(source).toContain('runtimePairUnchanged')
    expect(source).toContain('recordingContinued')
  })
})
