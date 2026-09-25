#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { assertNinjaMicPackageRelease } from './check-ninjamic-release.mjs'
import { packageAffectingChanges, readReleaseScriptTexts, referencedHarnessFiles } from './ninjamic-pkg-inputs.mjs'

if (process.argv.length !== 2) throw new Error('materialize-ninjamic-pkg.mjs accepts no arguments')
const engineRoot = resolve(import.meta.dirname, '..')
const git = (root, args) => execFileSync('/usr/bin/git', ['-C', root, ...args], {
  encoding: 'utf8', env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' }
}).trim()
const engineCommon = git(engineRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
const canonicalEngineRoot = realpathSync(dirname(engineCommon))
const defaultDriversRoot = resolve(canonicalEngineRoot, '..', 'drivers')
const configuredDriversRoot = process.env.JIDO_DRIVERS_SOURCE_ROOT
const driversRoot = realpathSync(configuredDriversRoot ? resolve(configuredDriversRoot) : defaultDriversRoot)
if (configuredDriversRoot && !isAbsolute(configuredDriversRoot)) throw new Error('JIDO_DRIVERS_SOURCE_ROOT must be absolute')
if (realpathSync(git(driversRoot, ['rev-parse', '--show-toplevel'])) !== driversRoot) throw new Error('drivers source is not an exact repository root')
if (git(driversRoot, ['status', '--porcelain', '--untracked-files=all']) !== '') throw new Error('drivers source repository must be clean')

const driversCommitSha = git(driversRoot, ['rev-parse', '--verify', 'HEAD^{commit}'])
const packageScriptRelative = 'mac/scripts/package.sh'
const packageScript = resolve(driversRoot, packageScriptRelative)
const packageScriptSha256 = createHash('sha256').update(readFileSync(packageScript)).digest('hex')
const destinationRoot = resolve(engineRoot, 'vendor/drivers')
const pkgDestination = join(destinationRoot, 'NinjaMic.pkg')
const manifestDestination = join(destinationRoot, 'NinjaMic.pkg.build.json')
const checker = resolve(engineRoot, 'scripts/check-ninjamic-pkg-lineage.mjs')

if (existsSync(pkgDestination) || existsSync(manifestDestination)) {
  if (!existsSync(pkgDestination) || !existsSync(manifestDestination)) throw new Error('NinjaMic package lineage is partial')
  execFileSync(process.execPath, [checker], { cwd: engineRoot, stdio: 'inherit' })
  assertNinjaMicPackageRelease(pkgDestination)
  const existing = JSON.parse(readFileSync(manifestDestination, 'utf8'))
  if (existing.schemaVersion === 2) {
    // 署名・公証済み(materialize-ninjamic-signed-pkg.mjs)。pkg を作った drivers commit が HEAD の祖先で、
    // その後の差分が pkg の入力に当たらない(文書・手順が参照しない試験ハーネス)なら同梱を維持する。入力が変われば作り直す
    const ancestor = spawnSync('/usr/bin/git', ['-C', driversRoot, 'merge-base', '--is-ancestor', existing.driversCommitSha, 'HEAD'])
    if (ancestor.status !== 0) throw new Error('NinjaMic signed package lineage commit is not an ancestor of the drivers HEAD')
    const changed = git(driversRoot, ['diff', '--name-only', `${existing.driversCommitSha}..HEAD`]).split('\n').filter(Boolean)
    const affecting = packageAffectingChanges(changed, referencedHarnessFiles(readReleaseScriptTexts(driversRoot)))
    if (affecting.length > 0) throw new Error(`NinjaMic signed package lineage is stale: drivers source changed since ${existing.driversCommitSha.slice(0, 7)} (${affecting.join(', ')})`)
    process.exit(0)
  }
  if (existing.driversCommitSha !== driversCommitSha || existing.packageScriptSha256 !== packageScriptSha256) {
    throw new Error('NinjaMic package lineage is stale for the current drivers source')
  }
  process.exit(0)
}

if (existsSync(destinationRoot) && (!lstatSync(destinationRoot).isDirectory() || lstatSync(destinationRoot).isSymbolicLink())) {
  throw new Error('vendor/drivers is not a physical directory')
}
mkdirSync(destinationRoot, { recursive: true })
if (readdirSync(destinationRoot).length !== 0) throw new Error('vendor/drivers contains an unowned artifact')
execFileSync('/bin/bash', [packageScript], { cwd: driversRoot, stdio: 'inherit', env: process.env })
if (git(driversRoot, ['status', '--porcelain', '--untracked-files=all']) !== '') throw new Error('drivers build mutated tracked or unignored source state')
const builtPkg = resolve(driversRoot, 'mac/build/NinjaMic.pkg')
assertNinjaMicPackageRelease(builtPkg)
const pkg = readFileSync(builtPkg)
const packageSha256 = createHash('sha256').update(pkg).digest('hex')
const signatureProbe = spawnSync('/usr/sbin/pkgutil', ['--check-signature', builtPkg], { encoding: 'utf8' })
const signature = `${signatureProbe.stdout ?? ''}${signatureProbe.stderr ?? ''}`
if (!signature.includes('Status: no signature')) throw new Error('local materializer accepts only the canonical unsigned package')
const manifest = {
  schemaVersion: 1,
  artifactId: 'NinjaMic.pkg',
  sourceRepository: 'jidou-tsuuyaku-drivers',
  driversCommitSha,
  packageScriptPath: packageScriptRelative,
  packageScriptSha256,
  packageSha256,
  packageSignatureStatus: 'unsigned-local-preflight',
  distributionAllowed: false
}
copyFileSync(builtPkg, pkgDestination, constants.COPYFILE_EXCL)
writeFileSync(manifestDestination, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
execFileSync(process.execPath, [checker], { cwd: engineRoot, stdio: 'inherit' })
