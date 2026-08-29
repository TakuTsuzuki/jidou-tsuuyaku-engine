#!/usr/bin/env node
import { resolve } from 'node:path'
import { verifyWhisperReleaseAssets } from './whisper-release-assets-lib.mjs'

let root = resolve(import.meta.dirname, '..')
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--root=')) root = resolve(arg.slice('--root='.length))
  else {
    process.stderr.write('usage: check-whisper-release-assets.mjs [--root=/absolute/path]\n')
    process.exit(64)
  }
}

try {
  const manifest = verifyWhisperReleaseAssets(root)
  const server = manifest.files.find((entry) => entry.path === 'whisper-server')
  process.stdout.write(`OK whisper.cpp source=${manifest.source.commit} server=${server.sha256}\n`)
} catch (error) {
  process.stderr.write(`NG whisper.cpp release assets: ${error instanceof Error ? error.message : 'unknown'}\n`)
  process.exit(1)
}
