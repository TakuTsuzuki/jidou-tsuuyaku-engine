#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []

function git(args) {
  const result = spawnSync('/usr/bin/git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(result.stderr.trim())
  return result.stdout
}

const files = git(['ls-files', '-z']).split('\0').filter(Boolean)
for (const path of files) {
  if (
    path.startsWith('src/main/commercial/') ||
    path.startsWith('src/preload/commercial/') ||
    path.startsWith('src/renderer/src/commercial/') ||
    path === '.env.commercial.example' ||
    path === 'scripts/materialize-commercial-runtime-config.ts'
  ) problems.push(`forbidden Commercial-exclusive path: ${path}`)
  if (path.startsWith('.env') && path !== '.env.example') problems.push(`forbidden environment file: ${path}`)
}

const modes = git(['ls-files', '-s']).split('\n').filter(Boolean)
for (const line of modes) {
  if (line.startsWith('120000 ')) problems.push(`symbolic link is not allowed: ${line.split('\t').at(-1)}`)
}

const manifest = JSON.parse(readFileSync(resolve(root, '.personal-upstream.json'), 'utf8'))
if (
  manifest.schemaVersion !== 1 ||
  manifest.sourceRepository !== 'TakuTsuzuki/jidou-tsuuyaku-engine' ||
  manifest.downstreamRepository !== 'TakuTsuzuki/jidou-tsuuyaku-personal' ||
  manifest.edition !== 'personal' ||
  !/^[0-9a-f]{40}$/.test(manifest.sourceCommit) ||
  !/^[0-9a-f]{64}$/.test(manifest.exportDigestSha256) ||
  !Array.isArray(manifest.managedFiles)
) problems.push('invalid Personal upstream manifest')
if (Array.isArray(manifest.managedFiles)) {
  const tracked = new Set(files)
  const missingManagedFiles = manifest.managedFiles.filter((path) => !tracked.has(path))
  if (missingManagedFiles.length > 0) {
    problems.push(`managed export files are not tracked: ${missingManagedFiles.join(', ')}`)
  }
}

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
if (pkg.name !== 'jidou-tsuuyaku-personal' || pkg.private !== true) problems.push('package identity is not Personal/private')
for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
  if (/commercial/iu.test(name) || /JIDO_EDITION\s*=\s*commercial/u.test(String(command))) {
    problems.push(`forbidden package command: ${name}`)
  }
}

const config = readFileSync(resolve(root, 'electron.vite.config.ts'), 'utf8')
if (config.includes('process.env.JIDO_EDITION') || !config.includes("src/main/personal/edition.ts")) {
  problems.push('build configuration is not fixed to Personal')
}

const sourcePaths = files.filter((path) => /\.(?:[cm]?[jt]sx?)$/u.test(path))
for (const path of sourcePaths) {
  const source = readFileSync(resolve(root, path), 'utf8')
  if (/from\s+['"][^'"]*\/commercial\//u.test(source) || /import\(['"][^'"]*\/commercial\//u.test(source)) {
    problems.push(`source imports a Commercial-exclusive module: ${path}`)
  }
}

if (problems.length > 0) {
  process.stderr.write(`NG: Personal source boundary violations ${problems.length}\n${problems.map((item) => `  - ${item}`).join('\n')}\n`)
  process.exit(1)
}
process.stdout.write(`OK: Personal-only source boundary (${files.length} tracked files)\n`)
