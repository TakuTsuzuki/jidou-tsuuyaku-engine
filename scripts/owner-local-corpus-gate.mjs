#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const OWNER_CORPUS_ENV_KEYS = Object.freeze([
  'JIDO_LOCAL_CORPUS_WORKSPACE_ROOT',
  'JIDO_LOCAL_CORPUS_ROOT',
  'JIDO_LOCAL_CORPUS_MANIFEST',
  'JIDO_LOCAL_AEC_BIN',
  'JIDO_LOCAL_WHISPER_BIN',
  'JIDO_LOCAL_WHISPER_MODEL',
  'JIDO_LOCAL_TRANSLATE_BIN'
])

export function ownerCorpusArguments(environment = process.env) {
  const missing = OWNER_CORPUS_ENV_KEYS.filter((key) => !environment[key])
  if (missing.length > 0) return { ok: false, reasonCode: 'owner_local_corpus_environment_missing' }
  return {
    ok: true,
    args: [
      '--profile', 'owner-release',
      '--workspace-root', environment.JIDO_LOCAL_CORPUS_WORKSPACE_ROOT,
      '--corpus-root', environment.JIDO_LOCAL_CORPUS_ROOT,
      '--manifest', environment.JIDO_LOCAL_CORPUS_MANIFEST,
      '--aec-bin', environment.JIDO_LOCAL_AEC_BIN,
      '--whisper-bin', environment.JIDO_LOCAL_WHISPER_BIN,
      '--whisper-model', environment.JIDO_LOCAL_WHISPER_MODEL,
      '--translate-bin', environment.JIDO_LOCAL_TRANSLATE_BIN
    ]
  }
}

export function runOwnerCorpusGate(environment = process.env) {
  const invocation = ownerCorpusArguments(environment)
  if (!invocation.ok) {
    process.stdout.write(`${JSON.stringify({
      schemaVersion: 1,
      status: 'RED',
      tier: 'owner-local',
      profile: 'owner-release',
      reasonCode: invocation.reasonCode,
      manifestSha256: null,
      whisper: null,
      scenarios: [],
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    })}\n`)
    return 1
  }
  const completed = spawnSync(
    process.execPath,
    ['--import', 'tsx', resolve('scripts/local-corpus-replay.ts'), ...invocation.args],
    { cwd: resolve('.'), env: environment, stdio: 'inherit' }
  )
  return completed.status === 0 ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = runOwnerCorpusGate(process.env)
}
