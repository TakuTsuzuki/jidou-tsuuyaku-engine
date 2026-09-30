/**
 * S9-9: 発売に必須の約束1〜7の関門(実機 E2E)が、導入するビルドの commit で通った記録があるかを判定する。
 * 2026-09-30 まで、install-personal.sh は「master の修正を含むか」(AP-124)しか見ず、実機の関門を
 * 通していない commit(6abe2c4・d14e11f)もそのまま所有者の /Applications へ入った。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GATES,
  buildGateRecord,
  checkGates,
  judgeGates,
  loadGateRecords,
  parseWaivers,
  writeGateRecord
} from '../scripts/release-gates.mjs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()

function commitFile(repo: string, path: string, text: string): string {
  mkdirSync(join(repo, path, '..'), { recursive: true })
  writeFileSync(join(repo, path), text)
  git(repo, 'add', path)
  git(repo, 'commit', '-q', '-m', `edit ${path}`)
  return git(repo, 'rev-parse', 'HEAD')
}

function fixture(): string {
  const repo = mkdtempSync(join(tmpdir(), 'release-gates-'))
  roots.push(repo)
  git(repo, 'init', '-q', '-b', 'master')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'config', 'user.name', 'test')
  commitFile(repo, 'src/a.ts', 'base\n')
  return repo
}

const source = (commit: string, dirty = false) => ({ commit, branch: 'master', dirty, target: 'dev' as const })
const at = (iso: string) => new Date(iso)

function passAll(commit: string, finishedAt = '2026-09-30T00:00:00Z') {
  return GATES.map((gate) => buildGateRecord({
    gate: gate.id, ok: true, checks: [], source: source(commit), startedAt: at(finishedAt), finishedAt: at(finishedAt)
  }))
}

describe('S9-9 release gate records', { timeout: 30_000 }, () => {
  it('maps every launch promise 1-7 to at least one gate', () => {
    const covered = new Set(GATES.flatMap((gate) => gate.promises))
    expect([...covered].sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
    for (const gate of GATES) expect(gate.command).toMatch(/^npm run test:e2e/u)
  })

  it('rejects an unknown gate id so a typo cannot write an unread record', () => {
    expect(() => buildGateRecord({
      gate: 'seqq', ok: true, checks: [], source: source('a'.repeat(40)), startedAt: at('2026-09-30T00:00:00Z')
    })).toThrow(/unknown gate/u)
  })

  it('passes only when every gate has a clean passing record for the same commit', () => {
    const commit = 'a'.repeat(40)
    const eligible = (c: string) => c === commit
    expect(judgeGates(passAll(commit), commit, { eligible }).ok).toBe(true)

    const missingOne = passAll(commit).filter((record) => record.gate !== 'simul-delivery')
    const verdict = judgeGates(missingOne, commit, { eligible })
    expect(verdict.ok).toBe(false)
    expect(verdict.gates.find((g) => g.gate === 'simul-delivery')?.state).toBe('missing')
  })

  it('lets the latest run decide: a later failure revokes an earlier pass', () => {
    const commit = 'b'.repeat(40)
    const later = buildGateRecord({
      gate: 'seq', ok: false, checks: [{ check: 'V3 zh→ja', outcome: '❌', detail: 'no AI voice' }],
      source: source(commit), startedAt: at('2026-09-30T01:00:00Z'), finishedAt: at('2026-09-30T01:05:00Z')
    })
    const verdict = judgeGates([...passAll(commit), later], commit, { eligible: (c) => c === commit })
    expect(verdict.ok).toBe(false)
    expect(verdict.gates.find((g) => g.gate === 'seq')).toMatchObject({ state: 'fail' })
  })

  it('ignores records from a dirty tree (the tested source is not the commit)', () => {
    const commit = 'c'.repeat(40)
    const records = passAll(commit).map((record) =>
      record.gate === 'mic' ? { ...record, source: { ...record.source, dirty: true } } : record)
    const verdict = judgeGates(records, commit, { eligible: (c) => c === commit })
    expect(verdict.gates.find((g) => g.gate === 'mic')?.state).toBe('missing')
  })

  it('accepts a waiver only with a reason, and reports it as waived rather than passed', () => {
    const commit = 'd'.repeat(40)
    const records = passAll(commit).filter((record) => record.gate !== 'start-real')
    const verdict = judgeGates(records, commit, {
      eligible: (c) => c === commit,
      waivers: parseWaivers(['start-real=owner が不在で部屋の実マイク録音ができない'])
    })
    expect(verdict.ok).toBe(true)
    expect(verdict.gates.find((g) => g.gate === 'start-real')).toMatchObject({ state: 'waived' })
    expect(() => parseWaivers(['start-real'])).toThrow(/reason/u)
    expect(() => parseWaivers(['nope=x'])).toThrow(/unknown gate/u)
  })

  it('reuses a record across later commits that change only docs and tests, not the app or the harness', () => {
    const repo = fixture()
    const tested = git(repo, 'rev-parse', 'HEAD')
    const recordsDir = join(repo, 'records')
    for (const record of passAll(tested)) writeGateRecord(recordsDir, record)

    const docsOnly = commitFile(repo, 'docs/NOTE.md', 'note\n')
    expect(checkGates(repo, docsOnly, { recordsDir }).ok).toBe(true)

    const harness = commitFile(repo, 'scripts/e2e/consecutive.ts', 'changed\n')
    const afterHarness = checkGates(repo, harness, { recordsDir })
    expect(afterHarness.ok).toBe(false)
    expect(afterHarness.gates.every((g) => g.state === 'missing')).toBe(true)
  })

  it('does not accept a record from a commit that is not an ancestor of the build', () => {
    const repo = fixture()
    git(repo, 'checkout', '-q', '-b', 'side')
    const side = commitFile(repo, 'docs/side.md', 'side\n')
    git(repo, 'checkout', '-q', 'master')
    const main = commitFile(repo, 'docs/main.md', 'main\n')
    const recordsDir = join(repo, 'records')
    for (const record of passAll(side)) writeGateRecord(recordsDir, record)
    expect(checkGates(repo, main, { recordsDir }).ok).toBe(false)
  })

  it('round-trips records through the records directory and skips unreadable files', () => {
    const repo = fixture()
    const recordsDir = join(repo, 'records')
    const commit = git(repo, 'rev-parse', 'HEAD')
    const path = writeGateRecord(recordsDir, passAll(commit)[0])
    expect(path).toContain(commit)
    writeFileSync(join(recordsDir, commit, 'broken.json'), '{')
    const records = loadGateRecords(recordsDir)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ schemaVersion: 1, gate: GATES[0].id, ok: true })
  })
})
