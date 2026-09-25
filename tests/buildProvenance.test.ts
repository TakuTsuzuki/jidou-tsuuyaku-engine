/**
 * AP-124: 導入物が master の修正を含むかを、ビルドに刻んだ出所(build-provenance.json)と実 git で判定する。
 * 2026-09-23 は AP-114 の修正が別ブランチにある間に、修正を含まないカレンダー系ブランチのビルドを
 * install-personal.sh で /Applications へ入れ、所有者は「直っていない」実物を使い続けた。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkInstall, judgeInstall, readGitProvenance } from '../scripts/build-provenance.mjs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()

/** master に修正コミットがあり、feature ブランチはその前から分岐している repo */
function fixture(): { repo: string; fixCommit: string } {
  const repo = mkdtempSync(join(tmpdir(), 'build-provenance-'))
  roots.push(repo)
  git(repo, 'init', '-q', '-b', 'master')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'config', 'user.name', 'test')
  writeFileSync(join(repo, 'a.txt'), 'base\n')
  git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'branch', 'feature')
  writeFileSync(join(repo, 'fix.txt'), 'AP-114\n')
  git(repo, 'add', 'fix.txt'); git(repo, 'commit', '-q', '-m', 'fix on master')
  const fixCommit = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'checkout', '-q', 'feature')
  writeFileSync(join(repo, 'b.txt'), 'feature\n')
  git(repo, 'add', 'b.txt'); git(repo, 'commit', '-q', '-m', 'feature work')
  return { repo, fixCommit }
}

function appWith(provenance: unknown): string {
  const app = mkdtempSync(join(tmpdir(), 'build-provenance-app-'))
  roots.push(app)
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true })
  if (provenance !== undefined) {
    writeFileSync(join(app, 'Contents', 'Resources', 'build-provenance.json'), JSON.stringify(provenance))
  }
  return app
}

// 実 git を何度も起動する。全体を並列で流すと既定の 5 s に届くことがある(2026-09-25 に1回観測)
describe('AP-124 build provenance', { timeout: 30_000 }, () => {
  it('records the exact commit, branch and tracked-file dirtiness of the build tree', () => {
    const { repo } = fixture()
    const clean = readGitProvenance(repo, { edition: 'personal', now: new Date('2026-09-25T00:00:00Z') })
    expect(clean).toMatchObject({
      schemaVersion: 1, edition: 'personal', branch: 'feature', dirty: false, builtAt: '2026-09-25T00:00:00.000Z'
    })
    expect(clean.commit).toBe(git(repo, 'rev-parse', 'HEAD'))
    writeFileSync(join(repo, 'a.txt'), 'edited\n')
    expect(readGitProvenance(repo, { edition: 'personal' }).dirty).toBe(true)
  })

  it('refuses a build that lacks a master fix and names the missing commit', () => {
    const { repo, fixCommit } = fixture()
    const app = appWith(readGitProvenance(repo, { edition: 'personal' }))
    const verdict = checkInstall(app, { repo, base: 'master' })
    expect(verdict.ok).toBe(false)
    expect(verdict.code).toBe('behind-base')
    expect(verdict.missing.map((line: string) => line.split(' ')[0])).toEqual([fixCommit.slice(0, 7)])
  })

  it('accepts a build that contains master, even with further branch work', () => {
    const { repo } = fixture()
    git(repo, 'merge', '-q', '--no-edit', 'master')
    const verdict = checkInstall(appWith(readGitProvenance(repo, { edition: 'personal' })), { repo, base: 'master' })
    expect(verdict).toMatchObject({ ok: true, code: 'ok', missing: [] })
  })

  it('accepts a build that lacks only master commits outside the app (docs/tests/evidence) and still names them', () => {
    const { repo } = fixture()
    git(repo, 'merge', '-q', '--no-edit', 'master')
    const app = appWith(readGitProvenance(repo, { edition: 'personal' }))
    git(repo, 'checkout', '-q', 'master')
    mkdirSync(join(repo, 'docs'), { recursive: true })
    writeFileSync(join(repo, 'docs', 'HANDOVER.md'), 'installed\n')
    writeFileSync(join(repo, 'NOTES.md'), 'note\n')
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'docs after install')
    const docsOnly = checkInstall(app, { repo, base: 'master' })
    expect(docsOnly).toMatchObject({ ok: true, code: 'ok-outside-app' })
    expect(docsOnly.missing).toHaveLength(1)

    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'speak.ts'), 'fix\n')
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'app fix after install')
    expect(checkInstall(app, { repo, base: 'master' })).toMatchObject({ ok: false, code: 'behind-base' })
  })

  it('refuses unstamped, dirty and unknown-commit builds instead of guessing', () => {
    const { repo } = fixture()
    git(repo, 'merge', '-q', '--no-edit', 'master')
    const stamped = readGitProvenance(repo, { edition: 'personal' })
    expect(checkInstall(appWith(undefined), { repo, base: 'master' }).code).toBe('provenance-missing')
    expect(checkInstall(appWith({ ...stamped, dirty: true }), { repo, base: 'master' }).code).toBe('dirty')
    expect(checkInstall(appWith({ ...stamped, commit: 'f'.repeat(40) }), { repo, base: 'master' }).code).toBe('commit-unknown')
  })

  it('judges in a fixed order so the first blocking reason is reported', () => {
    const provenance = { schemaVersion: 1, commit: 'a'.repeat(40), dirty: true }
    expect(judgeInstall(null, { commitKnown: true, baseContained: true }).code).toBe('provenance-missing')
    expect(judgeInstall(provenance, { commitKnown: false, baseContained: false }).code).toBe('dirty')
    expect(judgeInstall({ ...provenance, dirty: false }, { commitKnown: false, baseContained: false }).code).toBe('commit-unknown')
    expect(judgeInstall({ ...provenance, dirty: false }, { commitKnown: true, baseContained: false }).code).toBe('behind-base')
    expect(judgeInstall({ ...provenance, dirty: false }, { commitKnown: true, baseContained: true }).code).toBe('ok')
    expect(judgeInstall({ ...provenance, dirty: false }, { commitKnown: true, baseContained: false, missingOutsideApp: true }).code).toBe('ok-outside-app')
    expect(judgeInstall({ ...provenance, dirty: true }, { commitKnown: true, baseContained: false, missingOutsideApp: true }).code).toBe('dirty')
  })
})
