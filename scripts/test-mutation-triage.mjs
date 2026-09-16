#!/usr/bin/env node
// 変異選別(設計 §9): 導出/調停/接続の規則を 1 つずつ壊し、候補テストのどれが落ちるかを記録する。
// 出力: 変異ごとの検出テスト、どの変異も検出しないテスト(削除候補)、誰にも検出されない変異(規則が不要か検査が無い)。
//   node scripts/test-mutation-triage.mjs [--tests a.test.ts,b.test.ts] [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const testsArg = args.includes('--tests') ? args[args.indexOf('--tests') + 1].split(',') : [
  'tests/boost/derive.test.ts', 'tests/boost/property.test.ts', 'tests/scenario/boostLifecycle.test.ts',
  'tests/scenario/boostDifferential.test.ts', 'tests/scenario/listenProviderHold.test.ts',
  'tests/meetingProcessingMode.test.ts', 'tests/processingState.test.ts', 'tests/headerPerformanceMode.test.tsx',
  'tests/boostAvailability.test.ts', 'tests/cloudCredentialTransition.test.ts'
]
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null

/** 変異 = {file, find, replace}. find は 1 箇所に一致する必要がある */
const MUTATIONS = [
  { id: 'D1-leaving-off', file: 'src/main/boost/derive.ts', find: "if (intent.kind === 'revoked' || (intent.kind === 'admitted' && facts.meeting === 'ending')) {", replace: "if (false) {" },
  { id: 'D5-idle-checking-degrades', file: 'src/main/boost/derive.ts', find: "    if (facts.entry.kind === 'checking') {\n      // 再評価中は前の判断(ready)を維持する。障害ではない(AP-94 #1)", replace: "    if (false) {\n      // MUTATED" },
  { id: 'D7-active-without-provider', file: 'src/main/boost/derive.ts', find: "if (facts.session.kind === 'ready' && facts.providerMode === 'cloud') {", replace: "if (facts.session.kind === 'ready') {" },
  { id: 'D7b-minutes-partial-off', file: 'src/main/boost/derive.ts', find: "if (readiness.stt && !readiness.minutes && facts.lanes.minutes !== 'stopping') {", replace: "if (false) {" },
  { id: 'D8-failed-not-degraded', file: 'src/main/boost/derive.ts', find: "  if (facts.session.kind === 'failed') {\n    return {\n      kind: 'boost_degraded', scope: facts.scope, meeting: 'active', reason: facts.session.reason,", replace: "  if (false) {\n    return {\n      kind: 'boost_degraded', scope: facts.scope, meeting: 'active', reason: facts.session.reason," },
  { id: 'recovery-none-relaxed', file: 'src/main/boost/derive.ts', find: "if (reason === 'account_blocked' || reason === 'provider_unavailable') return 'none'", replace: "if (false) return 'none'" },
  { id: 'N-requested-rejected-stays', file: 'src/main/boost/reconciler.ts', find: "if (facts.entry.kind !== 'checking') this.intent = { kind: 'none' } // 入場拒否: 理由は local.entry が持つ", replace: "// MUTATED" },
  { id: 'N-leave-never-completes', file: 'src/main/boost/reconciler.ts', find: "if (intent.kind === 'revoked' && facts.cleanup === 'done') {", replace: "if (false) {" },
  { id: 'E-local-no-resolve', file: 'src/main/boost/reconciler.ts', find: "      case 'local':\n        wantLocalProvider()\n        if (facts.entry.kind === 'checking' && !facts.entryResolving) want({ kind: 'resolve_entry', trigger: this.entryTrigger })", replace: "      case 'local':\n        wantLocalProvider()" },
  { id: 'E-starting-no-provider', file: 'src/main/boost/reconciler.ts', find: "if (facts.providerMode !== 'cloud') { if (facts.speakIdle) want({ kind: 'apply_provider', mode: 'cloud' }); break }", replace: "if (facts.providerMode !== 'cloud') { break }" },
  { id: 'E-leaving-no-cleanup', file: 'src/main/boost/reconciler.ts', find: "if (facts.cleanup === 'not_started') want({ kind: 'run_cleanup', cause: state.cause })", replace: "// MUTATED" },
  { id: 'F-fence-off', file: 'src/main/boost/reconciler.ts', find: "if (generation !== this.facts.scope.generation) return false\n    this.facts = { ...this.facts, ...patch }", replace: "this.facts = { ...this.facts, ...patch }" },
  { id: 'C-cleanup-failure-ignored', file: 'src/main/boost/reconciler.ts', find: "this.applyFact(generation, { cleanup: 'retry_required' }, 'run_cleanup(failed)')", replace: "this.applyFact(generation, { cleanup: 'done' }, 'run_cleanup(failed)')" },
  { id: 'listen-hold-not-reset', file: 'src/main/listen.ts', find: "    this.providerEffectsBlockedUntilProcessingCommit = false\n    this.remoteAssembler.discard()", replace: "    this.remoteAssembler.discard()" }
]

function runTests(files) {
  const result = spawnSync('npx', ['vitest', 'run', ...files, '--reporter=json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const start = result.stdout.indexOf('{')
  if (start < 0) return { failed: new Set(), parseError: true }
  let report
  try { report = JSON.parse(result.stdout.slice(start)) } catch { return { failed: new Set(), parseError: true } }
  const failed = new Set()
  for (const file of report.testResults ?? []) for (const test of file.assertionResults ?? []) if (test.status === 'failed') failed.add(`${file.name.replace(process.cwd() + '/', '')} > ${test.fullName}`)
  const all = new Set()
  for (const file of report.testResults ?? []) for (const test of file.assertionResults ?? []) all.add(`${file.name.replace(process.cwd() + '/', '')} > ${test.fullName}`)
  return { failed, all }
}

const baseline = runTests(testsArg)
if (baseline.failed.size) { console.log('baseline に失敗があるため中断:', [...baseline.failed]); process.exit(2) }
const detections = new Map([...baseline.all].map((t) => [t, []]))
const undetected = []
for (const mutation of MUTATIONS) {
  const original = readFileSync(mutation.file, 'utf8')
  if (original.split(mutation.find).length !== 2) { console.log(`SKIP ${mutation.id}: find が 1 箇所に一致しない`); continue }
  writeFileSync(mutation.file, original.replace(mutation.find, mutation.replace))
  let result
  try { result = runTests(testsArg) } finally { writeFileSync(mutation.file, original) }
  const detectedBy = [...result.failed]
  if (detectedBy.length === 0) undetected.push(mutation.id)
  for (const test of detectedBy) detections.get(test)?.push(mutation.id)
  console.log(`${detectedBy.length ? 'RED ' : 'GREEN'} ${mutation.id}: ${detectedBy.length} tests`)
}
const dead = [...detections.entries()].filter(([, ids]) => ids.length === 0).map(([t]) => t)
console.log('\n--- 誰にも検出されない変異(規則が不要か検査が無い):', undetected)
console.log(`--- どの変異も検出しないテスト(削除/書き直し候補): ${dead.length}/${detections.size}`)
for (const t of dead) console.log('  ', t)
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ mutations: MUTATIONS.map((m) => m.id), undetected, detections: Object.fromEntries(detections) }, null, 1))
