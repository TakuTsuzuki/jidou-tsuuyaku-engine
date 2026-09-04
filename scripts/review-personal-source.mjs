#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { classifyDownstreamChange } from './personal-source/policy.mjs'

function fail(message) {
  process.stderr.write(`NG: ${message}\n`)
  process.exit(1)
}

const rootArgument = process.argv.find((value) => value.startsWith('--repo='))
const baseArgument = process.argv.find((value) => value.startsWith('--base='))
if (!rootArgument) fail('usage: node scripts/review-personal-source.mjs --repo=/path/to/personal-checkout [--base=<tag-or-commit>]')
const repo = resolve(rootArgument.slice('--repo='.length))

function git(args) {
  const result = spawnSync('/usr/bin/git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (result.status !== 0) fail(`git ${args[0]} failed: ${result.stderr.trim()}`)
  return result.stdout.trim()
}

const manifest = JSON.parse(readFileSync(resolve(repo, '.personal-upstream.json'), 'utf8'))
if (manifest.sourceRepository !== 'TakuTsuzuki/jidou-tsuuyaku-engine') fail('unexpected Personal upstream authority')
const base = baseArgument
  ? baseArgument.slice('--base='.length)
  : git(['tag', '--merged', 'HEAD', '--list', 'upstream-engine-*', '--sort=-version:refname']).split('\n')[0]
if (!base) fail('no upstream-engine-* baseline tag found; pass --base explicitly')
const head = git(['rev-parse', 'HEAD'])
const lines = git(['diff', '--name-status', '--find-renames', `${base}..${head}`]).split('\n').filter(Boolean)
const changes = lines.map((line) => {
  const fields = line.split('\t')
  const status = fields[0]
  const path = fields.at(-1)
  return { status, path, category: classifyDownstreamChange(path) }
})
const counts = changes.reduce((result, change) => {
  result[change.category] = (result[change.category] ?? 0) + 1
  return result
}, {})
process.stdout.write(`${JSON.stringify({ base, head, sourceCommit: manifest.sourceCommit, counts, changes }, null, 2)}\n`)
