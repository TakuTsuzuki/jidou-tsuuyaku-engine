#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync,
  renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  assertPortableMachORpaths, parseMachORpaths, sha256File, verifyWhisperReleaseAssets,
  WHISPER_BUILD_OPTIONS, WHISPER_EXECUTABLE_FILES, WHISPER_MANIFEST_NAME, WHISPER_REGULAR_FILES,
  WHISPER_RUNTIME_RELATIVE, WHISPER_SOURCE_AUTHORITY, WHISPER_SYMLINKS
} from './whisper-release-assets-lib.mjs'

if (process.argv.length !== 2) {
  process.stderr.write('usage: materialize-whisper-release-assets.mjs\n')
  process.exit(64)
}
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error(`whisper.cpp release assets require darwin/arm64, got ${process.platform}/${process.arch}`)
}

const root = resolve(import.meta.dirname, '..')
const run = (command, args, options = {}) => {
  const output = execFileSync(command, args, { cwd: root, encoding: 'utf8', ...options })
  return typeof output === 'string' ? output.trim() : ''
}
const commonGitDirectory = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'])
const canonicalRoot = resolve(commonGitDirectory, '..')
const source = join(canonicalRoot, 'vendor/whisper.cpp')
if (!existsSync(source)) throw new Error(`pinned local whisper.cpp source is missing: ${source}`)

const sourceHead = run('git', ['-C', source, 'rev-parse', 'HEAD'])
const sourceTag = run('git', ['-C', source, 'rev-parse', `${WHISPER_SOURCE_AUTHORITY.tag}^{}`])
const sourceOrigin = run('git', ['-C', source, 'remote', 'get-url', 'origin'])
const sourceDirty = run('git', ['-C', source, 'status', '--porcelain=v1', '--untracked-files=no'])
if (sourceHead !== WHISPER_SOURCE_AUTHORITY.commit || sourceTag !== WHISPER_SOURCE_AUTHORITY.commit ||
  sourceOrigin !== WHISPER_SOURCE_AUTHORITY.origin || sourceDirty !== '') {
  throw new Error('pinned local whisper.cpp source authority mismatch')
}
if (sha256File(join(source, 'LICENSE')) !== WHISPER_SOURCE_AUTHORITY.licenseSha256) {
  throw new Error('pinned local whisper.cpp license mismatch')
}

const target = resolve(root, WHISPER_RUNTIME_RELATIVE)
const targetParent = dirname(target)
const staging = join(targetParent, `.bin-materializing-${process.pid}`)
const backup = join(targetParent, `.bin-previous-${process.pid}`)
if (existsSync(target)) {
  try {
    verifyWhisperReleaseAssets(root)
    process.stdout.write(`OK ${WHISPER_RUNTIME_RELATIVE} source=${WHISPER_SOURCE_AUTHORITY.commit} reused=true\n`)
    process.exit(0)
  } catch (error) {
    process.stderr.write(`existing whisper.cpp release assets failed verification; rebuilding: ${error instanceof Error ? error.message : 'unknown'}\n`)
  }
}
const temporary = mkdtempSync(join(tmpdir(), 'jido-whisper-release-build-'))
const build = join(temporary, 'build')
const executableFiles = new Set(WHISPER_EXECUTABLE_FILES)

const makeRpathPortable = (path, destination) => {
  const originalRpaths = parseMachORpaths(run('/usr/bin/otool', ['-l', destination]))
  for (const rpath of originalRpaths) {
    if (rpath.startsWith('/')) {
      run('/usr/bin/install_name_tool', ['-delete_rpath', rpath, destination])
    }
  }
  if (!originalRpaths.includes('@loader_path')) {
    run('/usr/bin/install_name_tool', ['-add_rpath', '@loader_path', destination])
  }
  run('/usr/bin/codesign', ['--force', '--sign', '-', destination])
  const rewrittenRpaths = parseMachORpaths(run('/usr/bin/otool', ['-l', destination]))
  assertPortableMachORpaths(path, rewrittenRpaths)
}

try {
  const configureArgs = ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release']
  for (const [key, value] of Object.entries(WHISPER_BUILD_OPTIONS)) configureArgs.push(`-D${key}=${value}`)
  run('cmake', configureArgs, { stdio: 'inherit', encoding: undefined })
  run('cmake', ['--build', build, '--parallel', '12', '--target', 'whisper-server', 'whisper-cli'], {
    stdio: 'inherit', encoding: undefined
  })

  const builtRuntime = join(build, 'bin')
  mkdirSync(targetParent, { recursive: true })
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging)
  const files = []
  for (const path of WHISPER_REGULAR_FILES) {
    const built = join(builtRuntime, path)
    if (!existsSync(built) || !lstatSync(built).isFile()) throw new Error(`built runtime file is missing: ${path}`)
    const identity = run('file', [built])
    if (!identity.includes('Mach-O 64-bit') || !identity.includes('arm64')) {
      throw new Error(`built runtime is not arm64 Mach-O: ${path}`)
    }
    const destination = join(staging, path)
    copyFileSync(built, destination)
    chmodSync(destination, 0o755)
    if (executableFiles.has(path)) makeRpathPortable(path, destination)
    const stat = lstatSync(destination)
    files.push({ path, kind: 'file', byteLength: stat.size, sha256: sha256File(destination), mode: '755' })
  }
  for (const [path, expectedTarget] of Object.entries(WHISPER_SYMLINKS)) {
    const built = join(builtRuntime, path)
    if (!lstatSync(built).isSymbolicLink() || readlinkSync(built) !== expectedTarget) {
      throw new Error(`built runtime symlink mismatch: ${path}`)
    }
    symlinkSync(expectedTarget, join(staging, path))
    files.push({ path, kind: 'symlink', target: expectedTarget })
  }
  const manifest = {
    schemaVersion: 1,
    artifactId: 'whisper.cpp-arm64-metal-runtime',
    source: WHISPER_SOURCE_AUTHORITY,
    build: {
      configuration: 'Release',
      architecture: 'arm64',
      cmakeVersion: run('cmake', ['--version']).split('\n')[0],
      compilerVersion: run('xcrun', ['clang', '--version']).split('\n')[0],
      options: WHISPER_BUILD_OPTIONS
    },
    files: files.sort((a, b) => a.path.localeCompare(b.path))
  }
  writeFileSync(join(staging, WHISPER_MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`)

  rmSync(backup, { recursive: true, force: true })
  if (existsSync(target)) renameSync(target, backup)
  try {
    renameSync(staging, target)
    verifyWhisperReleaseAssets(root)
    rmSync(backup, { recursive: true, force: true })
  } catch (error) {
    rmSync(target, { recursive: true, force: true })
    if (existsSync(backup)) renameSync(backup, target)
    throw error
  }
  process.stdout.write(`OK ${WHISPER_RUNTIME_RELATIVE} source=${WHISPER_SOURCE_AUTHORITY.commit}\n`)
} finally {
  rmSync(temporary, { recursive: true, force: true })
  rmSync(staging, { recursive: true, force: true })
  rmSync(backup, { recursive: true, force: true })
}
