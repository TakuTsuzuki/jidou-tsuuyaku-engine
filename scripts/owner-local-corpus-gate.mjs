#!/usr/bin/env node
/**
 * S63-6 / R27: 配布buildのOWNER端末release gate。
 *
 * 現行の製品STTはApple SpeechAnalyzer(S62)なので、gateはApple経路のrunnerだけを起動する。
 * 旧Whisper runner(`local-corpus-replay.ts`)は将来研究用で、そのPASSはrelease証跡にしない。
 * ここはlauncherに徹し、前提判定・実回帰・合否はTypeScript runner側に一本化する。
 * 証跡は`test-results/local-corpus/`(Git非追跡)へ書き、raw音声・転写本文は一切出さない。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidenceDirectory = join(repoRoot, 'test-results', 'local-corpus')

function redReport(reasonCode) {
  return {
    schemaVersion: 2, status: 'RED', tier: 'owner-local', profile: 'owner-release',
    engine: 'apple-speechanalyzer-on-device', reasonCode, manifestSha256: null, apple: null,
    baselineRecordedAt: null, scenarios: [], contentFieldsEmitted: 0, externalTransmissions: 0
  }
}

export function ownerCorpusGateArguments(env, now = new Date()) {
  const stamp = now.toISOString().replace(/[:.]/gu, '-')
  // 未設定のpathはflagごと落とす。runnerが`missing_*`の固定codeでREDにする。
  const pairs = [
    ['--workspace-root', env.JIDO_LOCAL_CORPUS_WORKSPACE_ROOT],
    ['--corpus-root', env.JIDO_LOCAL_CORPUS_ROOT],
    ['--manifest', env.JIDO_LOCAL_CORPUS_MANIFEST],
    ['--aec-bin', env.JIDO_LOCAL_AEC_BIN],
    ['--apple-stt-bin', env.JIDO_LOCAL_APPLE_STT_BIN || join(repoRoot, 'vendor/bin/stt-apple')],
    ['--translate-bin', env.JIDO_LOCAL_TRANSLATE_BIN]
  ]
  return {
    evidenceOut: join(evidenceDirectory, `owner-release-${stamp}.json`),
    argv: [
      '--import', 'tsx', join(repoRoot, 'scripts/apple-corpus-replay.ts'),
      ...pairs.flatMap(([flag, value]) => (value ? [flag, value] : []))
    ]
  }
}

export function runOwnerCorpusGate(env = process.env) {
  const { evidenceOut, argv } = ownerCorpusGateArguments(env)
  // 空文字のpathはrunner側が`missing_*`のreasonCodeでREDにする(ここでは判定しない)。
  const completed = spawnSync(process.execPath, [...argv, '--evidence-out', evidenceOut], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30 * 60_000,
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let report = null
  const line = (completed.stdout ?? '').trim().split('\n').at(-1)
  if (line) {
    try {
      report = JSON.parse(line)
    } catch {
      report = null
    }
  }
  if (!report || report.schemaVersion !== 2) report = redReport('apple_gate_runner_failed')
  process.stdout.write(`${JSON.stringify(report)}\n`)
  try {
    mkdirSync(evidenceDirectory, { recursive: true })
    writeFileSync(join(evidenceDirectory, 'owner-release-latest.json'),
      `${JSON.stringify(report, null, 2)}\n`)
  } catch {
    // 証跡の書込み不能でgateの判定は変えない(status自体は標準出力に残る)。
  }
  return report.status === 'GREEN' ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = runOwnerCorpusGate()
}
