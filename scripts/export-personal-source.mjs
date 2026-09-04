#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  PERSONAL_DOWNSTREAM_REPOSITORY,
  PERSONAL_EXPORT_SCHEMA_VERSION,
  classifyPersonalSourcePath,
  createPersonalPackage,
  validatePersonalExportPaths
} from './personal-source/policy.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const templateRoot = resolve(repositoryRoot, 'scripts/personal-source/templates')

function fail(message) {
  process.stderr.write(`NG: ${message}\n`)
  process.exit(1)
}

function parseArgs(argv) {
  const result = { revision: 'HEAD', output: null }
  for (const arg of argv) {
    if (arg.startsWith('--revision=')) result.revision = arg.slice('--revision='.length)
    else if (arg.startsWith('--output=')) result.output = resolve(arg.slice('--output='.length))
    else fail(`unknown argument: ${arg}`)
  }
  if (!result.output) fail('usage: node scripts/export-personal-source.mjs --output=/empty/path [--revision=<commit>]')
  return result
}

function git(args, options = {}) {
  const result = spawnSync('/usr/bin/git', args, {
    cwd: repositoryRoot,
    encoding: options.encoding ?? 'buffer',
    maxBuffer: 256 * 1024 * 1024
  })
  if (result.status !== 0) {
    const error = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr
    fail(`git ${args[0]} failed: ${String(error).trim()}`)
  }
  return result.stdout
}

function resolveCommit(revision) {
  return String(git(['rev-parse', '--verify', `${revision}^{commit}`], { encoding: 'utf8' })).trim()
}

function listBlobs(commit) {
  const output = git(['ls-tree', '-r', '-z', '--full-tree', commit])
  return output.toString('utf8').split('\0').filter(Boolean).map((line) => {
    const match = /^(\d+)\s+(\w+)\s+([0-9a-f]+)\t(.+)$/u.exec(line)
    if (!match) fail(`unexpected git tree record: ${line}`)
    const [, mode, type, object, path] = match
    return { mode, type, object, path }
  })
}

function ensureEmptyOutput(output) {
  if (!existsSync(output)) {
    mkdirSync(output, { recursive: true })
    return
  }
  if (!statSync(output).isDirectory()) fail(`output is not a directory: ${output}`)
  if (readdirSync(output).length > 0) fail(`output must be empty: ${output}`)
}

function write(output, path, bytes, executable = false) {
  const target = resolve(output, path)
  const expectedPrefix = `${output}/`
  if (!target.startsWith(expectedPrefix)) fail(`unsafe output path: ${path}`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  if (executable) chmodSync(target, 0o755)
}

function template(path) {
  return readFileSync(resolve(templateRoot, path))
}

function stableDigest(files) {
  const hash = createHash('sha256')
  for (const entry of [...files].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(entry.path)
    hash.update('\0')
    hash.update(entry.bytes)
    hash.update('\0')
  }
  return hash.digest('hex')
}

const { revision, output } = parseArgs(process.argv.slice(2))
const sourceCommit = resolveCommit(revision)
ensureEmptyOutput(output)

const selected = listBlobs(sourceCommit).filter(({ path }) => classifyPersonalSourcePath(path).export)
validatePersonalExportPaths(selected.map(({ path }) => path))
const generated = []

for (const entry of selected) {
  if (entry.type !== 'blob') fail(`exported tree entry is not a blob: ${entry.path}`)
  if (entry.mode === '120000') fail(`symbolic links are not allowed in Personal export: ${entry.path}`)
  const bytes = git(['cat-file', 'blob', entry.object])
  generated.push({ path: entry.path, bytes, executable: entry.mode === '100755' })
}

const sourcePackageEntry = generated.find(({ path }) => path === 'package.json')
if (sourcePackageEntry) fail('package.json must be generated, not copied')
const sourcePackage = JSON.parse(String(git(['show', `${sourceCommit}:package.json`], { encoding: 'utf8' })))
const personalPackage = createPersonalPackage(sourcePackage)
generated.push({ path: 'package.json', bytes: Buffer.from(`${JSON.stringify(personalPackage, null, 2)}\n`) })

const lock = JSON.parse(String(git(['show', `${sourceCommit}:package-lock.json`], { encoding: 'utf8' })))
lock.name = personalPackage.name
if (lock.packages?.['']) lock.packages[''].name = personalPackage.name
const lockEntry = generated.find(({ path }) => path === 'package-lock.json')
if (!lockEntry) fail('package-lock.json is missing from the export')
lockEntry.bytes = Buffer.from(`${JSON.stringify(lock, null, 2)}\n`)

for (const [target, source, executable] of [
  ['README.md', 'README.md', false],
  ['AGENTS.md', 'AGENTS.md', false],
  ['CONTRIBUTING.md', 'CONTRIBUTING.md', false],
  ['.github/workflows/ci.yml', 'ci.yml', false],
  ['electron.vite.config.ts', 'electron.vite.config.ts', false],
  ['electron-builder.config.cjs', 'electron-builder.config.cjs', false],
  ['scripts/build-personal.sh', 'build-personal.sh', true],
  ['scripts/check-personal-source-boundary.mjs', 'check-personal-source-boundary.mjs', true]
]) {
  generated.push({ path: target, bytes: template(source), executable })
}
generated.push({
  path: 'docs/PERSONAL-SOURCE-SYNC.md',
  bytes: git(['show', `${sourceCommit}:docs/PERSONAL-SOURCE-SYNC.md`])
})

const duplicate = generated.map(({ path }) => path).find((path, index, paths) => paths.indexOf(path) !== index)
if (duplicate) fail(`generated path collides with copied source: ${duplicate}`)

const digest = stableDigest(generated)
const managedFiles = [...generated.map(({ path }) => path), '.personal-upstream.json'].sort()
const upstreamManifest = {
  schemaVersion: PERSONAL_EXPORT_SCHEMA_VERSION,
  sourceRepository: 'TakuTsuzuki/jidou-tsuuyaku-engine',
  sourceCommit,
  downstreamRepository: PERSONAL_DOWNSTREAM_REPOSITORY,
  edition: 'personal',
  historyPolicy: 'fresh-downstream-history',
  exportDigestSha256: digest,
  managedFiles
}
generated.push({
  path: '.personal-upstream.json',
  bytes: Buffer.from(`${JSON.stringify(upstreamManifest, null, 2)}\n`)
})

for (const entry of generated.sort((left, right) => left.path.localeCompare(right.path))) {
  write(output, entry.path, entry.bytes, entry.executable)
}

process.stdout.write(`${JSON.stringify({ status: 'ok', sourceCommit, exportDigestSha256: digest, files: generated.length, output })}\n`)
