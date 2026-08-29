#!/usr/bin/env node
import { resolve } from 'node:path'
import { SPEAKER_MODEL_AUTHORITY, verifySpeakerReleaseAssets } from './speaker-release-assets-lib.mjs'

let root = resolve(import.meta.dirname, '..')
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--root=')) root = resolve(arg.slice('--root='.length))
  else {
    process.stderr.write('usage: check-speaker-release-assets.mjs [--root=/absolute/path]\n')
    process.exit(64)
  }
}
try {
  verifySpeakerReleaseAssets(root)
  process.stdout.write(`OK speaker model bytes=${SPEAKER_MODEL_AUTHORITY.byteLength} sha256=${SPEAKER_MODEL_AUTHORITY.sha256} licenseReview=PENDING_OWNER_BACKLOG\n`)
} catch (error) {
  process.stderr.write(`NG speaker release asset: ${error instanceof Error ? error.message : 'unknown'}\n`)
  process.exit(1)
}
