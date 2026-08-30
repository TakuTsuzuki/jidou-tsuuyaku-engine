import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createCommercialRuntimeConfigResource } from '../src/main/commercial/config'

const outputArguments = process.argv.slice(2).filter((argument) => argument.startsWith('--output='))
if (process.argv.length !== 3 || outputArguments.length !== 1) {
  throw new Error('usage: materialize-commercial-runtime-config.ts --output=<new-file>')
}

const output = outputArguments[0].slice('--output='.length)
if (!isAbsolute(output)) throw new Error('Commercial runtime config output path must be absolute')

const resource = createCommercialRuntimeConfigResource(process.env)
if (!resource) {
  throw new Error('Commercial runtime config rejected: require configured exact authority pair and publishable key')
}

// No partial/stale file may survive validation failure, and an existing output is never overwritten.
const fd = openSync(output, 'wx', 0o600)
try {
  writeFileSync(fd, resource)
  fsyncSync(fd)
} finally {
  closeSync(fd)
}
