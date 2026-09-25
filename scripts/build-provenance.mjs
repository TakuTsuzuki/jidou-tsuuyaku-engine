#!/usr/bin/env node
// AP-124: ビルドの出所(commit・branch・未コミット変更の有無)を配布物へ刻み、導入時に
// 「統合先(master)の修正をすべて含むか」を実 git で判定する。
//
//   node scripts/build-provenance.mjs write <out.json> --edition=personal|commercial
//   node scripts/build-provenance.mjs check <app> [--base=master]    # 導入してよいか(NG は exit 1)
//   node scripts/build-provenance.mjs status <app> [--base=master]   # 判定を表示するだけ(常に exit 0)
//
// なぜ要るか: 2026-09-23 に AP-114(同時通訳中に生声が届く)の修正が別ブランチにある間、
// 修正を含まないカレンダー系ブランチのビルドを /Applications へ入れた。asar の一致だけでは
// 「どのソースのビルドか」は分からず、所有者は修正の無いアプリで同じ事故を繰り返した。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROVENANCE_FILE = 'build-provenance.json'

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const gitOk = (cwd, args) => {
  try { execFileSync('git', args, { cwd, stdio: 'ignore' }); return true } catch { return false }
}

/** ビルド直前の作業ツリーの出所。dirty は追跡ファイルの未コミット変更だけを見る(未追跡の試験出力では立てない) */
export function readGitProvenance(cwd, { edition, now = new Date() }) {
  return {
    schemaVersion: 1,
    edition,
    commit: git(cwd, ['rev-parse', 'HEAD']),
    branch: git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: git(cwd, ['status', '--porcelain', '--untracked-files=no']).length > 0,
    builtAt: now.toISOString()
  }
}

/**
 * 判定の順序は固定: 出所なし → 未コミット変更 → この repo に無い commit → 統合先を含まない。
 * 統合先を含まなくても、欠けている変更がアプリに入らない場所だけ(`missingOutsideApp`)なら導入してよい
 */
export function judgeInstall(provenance, { commitKnown, baseContained, missingOutsideApp = false }) {
  if (!provenance || provenance.schemaVersion !== 1 || typeof provenance.commit !== 'string') {
    return { ok: false, code: 'provenance-missing' }
  }
  if (provenance.dirty !== false) return { ok: false, code: 'dirty' }
  if (!commitKnown) return { ok: false, code: 'commit-unknown' }
  if (!baseContained) return missingOutsideApp ? { ok: true, code: 'ok-outside-app' } : { ok: false, code: 'behind-base' }
  return { ok: true, code: 'ok' }
}

/**
 * アプリの bundle に入らない場所(文書・試験・証跡)。導入後に文書だけを直した commit で「修正を欠く」と出さない
 * (出続ける NG は読まれなくなる = AP-126 と同じ型)。判定できない場所はアプリに入るものとして扱う
 */
export const outsideApp = (path) =>
  path.startsWith('docs/') || path.startsWith('tests/') || path.startsWith('test-results/') || /^[^/]+\.md$/u.test(path)

export function readAppProvenance(app) {
  const path = join(app, 'Contents', 'Resources', PROVENANCE_FILE)
  if (!existsSync(path)) return null
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

/** 導入物の出所を repo の統合先と突き合わせる。missing は導入物に無い統合先の commit(新しい順、`<short> <subject>`) */
export function checkInstall(app, { repo, base = 'master' }) {
  const provenance = readAppProvenance(app)
  const commit = typeof provenance?.commit === 'string' ? provenance.commit : ''
  const commitKnown = /^[0-9a-f]{40}$/u.test(commit) && gitOk(repo, ['cat-file', '-e', `${commit}^{commit}`])
  const baseContained = commitKnown && gitOk(repo, ['merge-base', '--is-ancestor', base, commit])
  // 統合先にあって導入物に無い変更(分岐点から統合先までの差分)がアプリの外だけか
  const missingOutsideApp = commitKnown && !baseContained && git(repo, ['diff', '--name-only', `${commit}...${base}`])
    .split('\n').filter(Boolean).every(outsideApp)
  const verdict = judgeInstall(provenance, { commitKnown, baseContained, missingOutsideApp })
  const missing = commitKnown && !baseContained
    ? git(repo, ['log', '--format=%h %s', '--abbrev=7', `${commit}..${base}`]).split('\n').filter(Boolean)
    : []
  return { ...verdict, provenance, base, missing }
}

const MESSAGES = {
  'provenance-missing': 'ビルドの出所(build-provenance.json)がありません。scripts/build-edition.sh でビルドし直してください',
  dirty: '未コミットの変更を含むツリーのビルドです。コミットしてからビルドし直してください',
  'commit-unknown': 'ビルド元の commit がこの repo にありません(別の clone か、消えたブランチのビルドです)',
  'behind-base': '統合先に入っている修正を含まないビルドです'
}

function describe(verdict) {
  const p = verdict.provenance
  const origin = p?.commit ? `${p.commit.slice(0, 7)} (${p.branch ?? '?'}${p.dirty ? ' +dirty' : ''}, built ${p.builtAt ?? '?'})` : '出所不明'
  const lines = [`build: ${origin}`, `base : ${verdict.base}`]
  if (!verdict.ok) lines.push(`NG: ${MESSAGES[verdict.code]}`)
  if (verdict.missing.length > 0) {
    lines.push(`導入物に無い ${verdict.base} の commit: ${verdict.missing.length} 件${verdict.code === 'ok-outside-app' ? '(文書・試験だけで、アプリの中身は同じ)' : ''}`)
    for (const line of verdict.missing.slice(0, 20)) lines.push(`  ${line}`)
    if (verdict.missing.length > 20) lines.push(`  …ほか ${verdict.missing.length - 20} 件`)
  }
  if (verdict.ok) lines.push(`OK: ${verdict.base} のアプリの修正をすべて含むビルドです`)
  return lines.join('\n')
}

function main(argv) {
  const [command, target, ...rest] = argv
  const option = (name, fallback) => rest.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
  const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))
  if (command === 'write' && target) {
    const edition = option('edition')
    if (edition !== 'personal' && edition !== 'commercial') throw new Error('--edition=personal|commercial is required')
    const provenance = readGitProvenance(repo, { edition })
    writeFileSync(target, `${JSON.stringify(provenance, null, 2)}\n`)
    console.log(`provenance: ${provenance.commit.slice(0, 7)} (${provenance.branch}${provenance.dirty ? ' +dirty' : ''})`)
    return 0
  }
  if ((command === 'check' || command === 'status') && target) {
    const verdict = checkInstall(target, { repo, base: option('base', 'master') })
    console.log(describe(verdict))
    return command === 'check' && !verdict.ok ? 1 : 0
  }
  console.error('usage: build-provenance.mjs write <out.json> --edition=<e> | check <app> [--base=master] | status <app> [--base=master]')
  return 64
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
