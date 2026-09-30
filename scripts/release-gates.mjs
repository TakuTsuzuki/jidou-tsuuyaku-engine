#!/usr/bin/env node
// S9-9: 発売に必須の約束1〜7の関門(実機 E2E)を、どの commit で通したかを機械が記録し、導入時に照合する。
//
//   node scripts/release-gates.mjs status [<app> | --commit=<sha>]          # 関門ごとの状態を表示する(常に exit 0)
//   node scripts/release-gates.mjs check <app> [--waive=<gate>=<理由>]...   # 導入してよいか(NG は exit 1)
//
// 記録は各 E2E の終わりに recordGateRun() が書く。置き場所は本体の作業ツリー(worktree でも共有)の
// scripts/e2e/reports/gates/<commit>/<gate>-<時刻>.json(gitignore 配下。push しない)。
//
// なぜ要るか: 2026-09-30 まで install-personal.sh は「master の修正を含むか」(AP-124)だけを見ており、
// 実機の関門を通していない commit(6abe2c4・d14e11f)も所有者の /Applications へ入った。
// 「発売できる」は、所有者が使うその commit で約束を実機で確かめた記録があるときだけ言える。
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { outsideApp, readAppProvenance, readGitProvenance } from './build-provenance.mjs'

/**
 * 約束(Release Plan「発売に必須の約束」)と関門の対応。関門を足す・外すときは Release Plan と同時に変える。
 * @type {ReadonlyArray<{ id: string, promises: number[], command: string, summary: string }>}
 */
export const GATES = Object.freeze([
  { id: 'e2e-local', promises: [1], command: 'npm run test:e2e:local', summary: '端末内の V1/V2/V5/V8拒否/V11/V13(字幕の欠落・流量・表示)' },
  { id: 'seq', promises: [2, 4, 7], command: 'npm run test:e2e:seq', summary: 'V3 逐次通訳の実信号と idle 復帰(ja→en/en→ja/zh→en/zh→ja)、前後の既定入力' },
  { id: 'e2e-cloud', promises: [3], command: 'npm run test:e2e', summary: 'cloud の V8(画面と同じ入口で Boost → 同時通訳)' },
  { id: 'simul-delivery', promises: [3, 4], command: 'npm run test:e2e:simul-delivery', summary: '同時通訳の訳音声が仮想マイクへ届き、入力の奪取から戻り、終了後に既定入力が元へ戻る' },
  { id: 'start-real', promises: [5], command: 'npm run test:e2e:start-real', summary: '実ボタン→実スピーカー→実マイク→保存→履歴(owner の居る部屋で)' },
  { id: 'mic', promises: [6], command: 'npm run test:e2e:mic', summary: 'V9 実マイクの小さい声' }
])

/**
 * @typedef {{ commit: string, branch: string, dirty: boolean, target: 'dev' | 'packaged', app?: string }} RunSource
 * @typedef {{ check: string, outcome: string, detail: string }} GateCheck
 * @typedef {{ schemaVersion: 1, gate: string, promises: number[], ok: boolean, source: RunSource, startedAt: string, finishedAt: string, checks: GateCheck[] }} GateRecord
 */

const GATE_IDS = new Set(GATES.map((gate) => gate.id))
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const gitOk = (cwd, args) => {
  try { execFileSync('git', args, { cwd, stdio: 'ignore' }); return true } catch { return false }
}

/** 記録の置き場所。worktree で回した E2E も本体の作業ツリーへ書き、導入(本体で実行)から読めるようにする */
export function defaultRecordsDir(repo) {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return join(dirname(common), 'scripts', 'e2e', 'reports', 'gates')
}

/**
 * 検証した源。開発版(npm run dev)は作業ツリーの HEAD、配布物はビルドに刻んだ出所(build-provenance.json)
 * @returns {{ commit: string, branch: string, dirty: boolean, target: 'dev' | 'packaged', app?: string }}
 */
export function readRunSource(repo, app) {
  if (app) {
    const provenance = readAppProvenance(app)
    if (!provenance?.commit) throw new Error(`build-provenance.json がありません: ${app}`)
    return { commit: provenance.commit, branch: provenance.branch ?? '?', dirty: provenance.dirty !== false, target: 'packaged', app }
  }
  const { commit, branch, dirty } = readGitProvenance(repo, { edition: 'personal' })
  return { commit, branch, dirty, target: 'dev' }
}

/**
 * @param {{ gate: string, ok: boolean, checks: GateCheck[], source: RunSource, startedAt: Date, finishedAt?: Date }} run
 * @returns {GateRecord}
 */
export function buildGateRecord({ gate, ok, checks, source, startedAt, finishedAt = new Date() }) {
  if (!GATE_IDS.has(gate)) throw new Error(`unknown gate: ${gate}`)
  const def = GATES.find((g) => g.id === gate)
  return {
    schemaVersion: 1,
    gate,
    promises: def.promises,
    ok: ok === true,
    source,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    checks
  }
}

/** @param {string} recordsDir @param {GateRecord} record */
export function writeGateRecord(recordsDir, record) {
  const dir = join(recordsDir, record.source.commit)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${record.gate}-${record.finishedAt.replace(/[:.]/gu, '-')}.json`)
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`)
  return path
}

/** @param {string} recordsDir @returns {GateRecord[]} */
export function loadGateRecords(recordsDir) {
  if (!existsSync(recordsDir)) return []
  const records = []
  for (const commit of readdirSync(recordsDir, { withFileTypes: true })) {
    if (!commit.isDirectory()) continue
    for (const file of readdirSync(join(recordsDir, commit.name))) {
      if (!file.endsWith('.json')) continue
      try {
        const record = JSON.parse(readFileSync(join(recordsDir, commit.name, file), 'utf8'))
        if (record?.schemaVersion === 1 && GATE_IDS.has(record.gate) && typeof record.source?.commit === 'string') {
          records.push(record)
        }
      } catch {
        // 書きかけ・壊れた記録は無いものとして扱う(通った証拠にしない)
      }
    }
  }
  return records
}

/** `--waive=<gate>=<理由>` の値。理由の無い免除は受け付けない(免除したことが後から読めるように) */
/** @param {string[]} values @returns {Map<string, string>} */
export function parseWaivers(values) {
  const waivers = new Map()
  for (const value of values) {
    const at = value.indexOf('=')
    const gate = at < 0 ? value : value.slice(0, at)
    const reason = at < 0 ? '' : value.slice(at + 1).trim()
    if (!GATE_IDS.has(gate)) throw new Error(`unknown gate: ${gate}`)
    if (!reason) throw new Error(`waiver for ${gate} needs a reason (--waive=${gate}=<理由>)`)
    waivers.set(gate, reason)
  }
  return waivers
}

/**
 * 関門ごとに、対象 commit で使える記録(eligible な commit・未コミット変更なし)のうち最新の1件で決める。
 * 後の失敗は前の合格を取り消す。記録が無ければ missing、免除があれば waived
 */
/**
 * @param {GateRecord[]} records
 * @param {string} commit
 * @param {{ eligible: (commit: string) => boolean, waivers?: Map<string, string> }} options
 */
export function judgeGates(records, commit, { eligible, waivers = new Map() }) {
  const gates = GATES.map((def) => {
    const latest = records
      .filter((record) => record.gate === def.id && record.source.dirty === false && eligible(record.source.commit))
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))[0]
    if (latest?.ok) return { gate: def.id, promises: def.promises, state: 'pass', record: latest }
    if (waivers.has(def.id)) return { gate: def.id, promises: def.promises, state: 'waived', reason: waivers.get(def.id), record: latest }
    return { gate: def.id, promises: def.promises, state: latest ? 'fail' : 'missing', record: latest }
  })
  return { commit, ok: gates.every((g) => g.state === 'pass' || g.state === 'waived'), gates }
}

/**
 * 記録の commit がビルドの commit と同じか、祖先でその後の差分がアプリの外(文書・試験)だけなら使える。
 * scripts/(E2E そのもの)の変更は関門の中身を変えるので、記録を持ち越さない
 */
/**
 * @param {string} repo
 * @param {string} commit
 * @param {{ recordsDir?: string, waivers?: Map<string, string> }} [options]
 */
export function checkGates(repo, commit, { recordsDir = defaultRecordsDir(repo), waivers } = {}) {
  const cache = new Map()
  const eligible = (candidate) => {
    if (candidate === commit) return true
    if (!cache.has(candidate)) {
      const usable = /^[0-9a-f]{40}$/u.test(candidate) &&
        gitOk(repo, ['cat-file', '-e', `${candidate}^{commit}`]) &&
        gitOk(repo, ['merge-base', '--is-ancestor', candidate, commit]) &&
        git(repo, ['diff', '--name-only', candidate, commit]).split('\n').filter(Boolean).every(outsideApp)
      cache.set(candidate, usable)
    }
    return cache.get(candidate)
  }
  return judgeGates(loadGateRecords(recordsDir), commit, { eligible, waivers })
}

/** E2E の終わりに呼ぶ。記録の失敗で試験の結果を変えない(警告だけ出す) */
/**
 * @param {{ repo: string, gate: string, ok: boolean, checks: GateCheck[], startedAt: Date, app?: string }} run
 */
export function recordGateRun({ repo, gate, ok, checks, startedAt, app }) {
  try {
    const source = readRunSource(repo, app)
    const path = writeGateRecord(defaultRecordsDir(repo), buildGateRecord({ gate, ok, checks, source, startedAt }))
    const note = source.dirty ? '(未コミット変更あり: 関門の証拠には数えない)' : ''
    console.log(`[gate] ${gate} ${ok ? 'PASS' : 'FAIL'} @ ${source.commit.slice(0, 7)} → ${path}${note}`)
    return path
  } catch (err) {
    console.warn(`[gate] ${gate} の記録を書けませんでした: ${err.message}`)
    return null
  }
}

const STATE_LABEL = { pass: '✅ 合格', fail: '❌ 失敗', missing: '— 記録なし', waived: '⚠ 免除' }

function describe(verdict) {
  const lines = [`commit: ${verdict.commit.slice(0, 7)}`]
  for (const g of verdict.gates) {
    const def = GATES.find((d) => d.id === g.gate)
    const when = g.record ? ` ${g.record.finishedAt} @${g.record.source.commit.slice(0, 7)}` : ''
    const why = g.state === 'waived' ? ` 理由: ${g.reason}` : ''
    lines.push(`  ${STATE_LABEL[g.state]}  ${g.gate.padEnd(14)} 約束${g.promises.join('・')}${when}${why}`)
    if (g.state === 'missing' || g.state === 'fail') lines.push(`      → ${def.command}`)
  }
  const waived = verdict.gates.filter((g) => g.state === 'waived').map((g) => g.gate)
  lines.push(!verdict.ok ? 'NG: 関門が通っていない commit です'
    : waived.length > 0 ? `OK(免除あり): ${waived.join('・')} は通していません。発売の条件は満たしていません`
      : 'OK: 約束1〜7の関門がすべてこの commit で通っています')
  return lines.join('\n')
}

function main(argv) {
  const [command, ...rest] = argv
  const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const options = rest.filter((arg) => arg.startsWith('--'))
  const target = rest.find((arg) => !arg.startsWith('--'))
  const option = (name) => options.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const commitOf = () => option('commit') ?? (target ? readAppProvenance(target)?.commit : git(repo, ['rev-parse', 'HEAD']))
  if (command === 'status' || command === 'check') {
    const commit = commitOf()
    if (!commit) { console.error(`NG: ビルドの出所がありません: ${target}`); return 1 }
    const waivers = parseWaivers(options.filter((arg) => arg.startsWith('--waive=')).map((arg) => arg.slice('--waive='.length)))
    const verdict = checkGates(repo, git(repo, ['rev-parse', commit]), { waivers })
    console.log(describe(verdict))
    if (command === 'check' && verdict.ok && waivers.size > 0) {
      // 免除して導入した事実を残す(後から「関門を通した」と読み違えないように)
      const log = join(defaultRecordsDir(repo), 'waivers.jsonl')
      mkdirSync(dirname(log), { recursive: true })
      appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), commit: verdict.commit, waivers: Object.fromEntries(waivers) })}\n`)
    }
    return command === 'check' && !verdict.ok ? 1 : 0
  }
  console.error('usage: release-gates.mjs status [<app> | --commit=<sha>] | check <app> [--waive=<gate>=<理由>]...')
  return 64
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (err) {
    console.error(`NG: ${err.message}`)
    process.exitCode = 64
  }
}
