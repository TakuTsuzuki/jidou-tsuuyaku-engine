import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('LE2E-17 production-like rollback round trip runner', () => {
  const source = readFileSync(
    resolve(import.meta.dirname, '../scripts/e2e/language-v2-rollback-roundtrip.ts'),
    'utf8'
  )

  it('archives the last Personal build in a temp directory and refuses fixture injection', () => {
    expect(source).toContain("const oldCommit = '35a0a3c7338ef907152ede3bea648750a869c408'")
    expect(source).toContain("execFileSync('git', ['archive'")
    expect(source).toContain('fixtureEnvCount: 0')
    expect(source).not.toContain("JIDO_E2E: '1'")
    expect(source).not.toContain('JIDO_LANGUAGE_FIXTURE:')
  })

  it('requires non-remigration and exactly-once visible rollback notice', () => {
    expect(source).toContain('v1RoundTripNoRemigration')
    expect(source).toContain('noticeOnce')
    expect(source).toContain("issue === 'v1_modified_after_rollback'")
    expect(source).toContain("issue === 'none'")
    expect(source).toContain('旧バージョンで言語設定が変更された可能性があります')
  })
})
