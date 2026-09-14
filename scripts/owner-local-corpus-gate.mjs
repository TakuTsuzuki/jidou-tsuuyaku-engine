#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

/** The previous corpus runner certifies Whisper, not the current Apple recognizer.
 * Keep releases RED until an Apple corpus runner has equivalent quality/cleanup evidence.
 * Do not execute the retired engine or accept its PASS as current release evidence.
 */
export function runOwnerCorpusGate() {
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1, status: 'RED', tier: 'owner-local', profile: 'owner-release',
    reasonCode: 'apple_owner_corpus_qualification_pending', manifestSha256: null,
    whisper: null, scenarios: [], contentFieldsEmitted: 0, externalTransmissions: 0
  })}\n`)
  return 1
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = runOwnerCorpusGate()
}
