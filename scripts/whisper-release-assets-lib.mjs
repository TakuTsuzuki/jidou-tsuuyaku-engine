import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  lstatSync, readFileSync, readlinkSync, readdirSync
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export const WHISPER_RUNTIME_RELATIVE = 'vendor/whisper.cpp/build/bin'
export const WHISPER_MANIFEST_NAME = 'jido-whisper-release-assets.json'
export const WHISPER_SOURCE_AUTHORITY = Object.freeze({
  origin: 'https://github.com/ggml-org/whisper.cpp.git',
  commit: '306c88f4d1286aec1bf96e544632897886af5501',
  tag: 'v1.9.2',
  license: 'MIT',
  licenseSha256: '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'
})
export const WHISPER_BUILD_OPTIONS = Object.freeze({
  BUILD_SHARED_LIBS: 'ON',
  CMAKE_OSX_ARCHITECTURES: 'arm64',
  GGML_ACCELERATE: 'ON',
  GGML_BLAS: 'ON',
  GGML_CPU_ARM_ARCH: 'armv8.2-a+dotprod+fp16',
  GGML_METAL: 'ON',
  GGML_NATIVE: 'OFF',
  WHISPER_BUILD_EXAMPLES: 'ON',
  WHISPER_BUILD_SERVER: 'ON'
})
export const WHISPER_REGULAR_FILES = Object.freeze([
  'libggml-base.0.18.1.dylib',
  'libggml-blas.0.18.1.dylib',
  'libggml-cpu.0.18.1.dylib',
  'libggml-metal.0.18.1.dylib',
  'libggml.0.18.1.dylib',
  'libwhisper.1.9.2.dylib',
  'whisper-cli',
  'whisper-server'
])
export const WHISPER_EXECUTABLE_FILES = Object.freeze(['whisper-server', 'whisper-cli'])
export const WHISPER_SYMLINKS = Object.freeze({
  'libggml-base.0.dylib': 'libggml-base.0.18.1.dylib',
  'libggml-base.dylib': 'libggml-base.0.dylib',
  'libggml-blas.0.dylib': 'libggml-blas.0.18.1.dylib',
  'libggml-blas.dylib': 'libggml-blas.0.dylib',
  'libggml-cpu.0.dylib': 'libggml-cpu.0.18.1.dylib',
  'libggml-cpu.dylib': 'libggml-cpu.0.dylib',
  'libggml-metal.0.dylib': 'libggml-metal.0.18.1.dylib',
  'libggml-metal.dylib': 'libggml-metal.0.dylib',
  'libggml.0.dylib': 'libggml.0.18.1.dylib',
  'libggml.dylib': 'libggml.0.dylib',
  'libwhisper.1.dylib': 'libwhisper.1.9.2.dylib',
  'libwhisper.dylib': 'libwhisper.1.dylib'
})

export const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const sha256File = (path) => sha256Bytes(readFileSync(path))

function fail(message) {
  throw new Error(message)
}

export function parseMachORpaths(otoolOutput) {
  const rpaths = []
  let inRpathCommand = false
  for (const line of otoolOutput.split(/\r?\n/)) {
    const command = line.match(/^\s*cmd\s+(\S+)\s*$/)
    if (command) {
      inRpathCommand = command[1] === 'LC_RPATH'
      continue
    }
    if (!inRpathCommand) continue
    const path = line.match(/^\s*path\s+(.+?)\s+\(offset\s+\d+\)\s*$/)
    if (path) {
      rpaths.push(path[1])
      inRpathCommand = false
    }
  }
  return rpaths
}

export function assertPortableMachORpaths(label, rpaths) {
  const absolute = rpaths.find((rpath) => isAbsolute(rpath))
  if (absolute) fail(`non-portable LC_RPATH in ${label}: ${absolute}`)
  if (!rpaths.some((rpath) => rpath === '@loader_path' || rpath.startsWith('@loader_path/'))) {
    fail(`missing @loader_path LC_RPATH in ${label}`)
  }
}

function exactObject(actual, expected, label) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) fail(`${label} must be an object`)
  const actualKeys = Object.keys(actual).sort()
  const expectedKeys = Object.keys(expected).sort()
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) fail(`${label} keys mismatch`)
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) fail(`${label} mismatch: ${key}`)
  }
}

export function verifyWhisperReleaseAssetLineage(root) {
  const runtime = resolve(root, WHISPER_RUNTIME_RELATIVE)
  const manifestPath = join(runtime, WHISPER_MANIFEST_NAME)
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    fail(`missing/invalid manifest: ${error instanceof Error ? error.message : 'unknown'}`)
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('manifest must be an object')
  if (manifest.schemaVersion !== 1 || manifest.artifactId !== 'whisper.cpp-arm64-metal-runtime') {
    fail('manifest identity mismatch')
  }
  try {
    exactObject(manifest.source, WHISPER_SOURCE_AUTHORITY, 'source authority')
  } catch (error) {
    fail(`source authority mismatch: ${error instanceof Error ? error.message : 'unknown'}`)
  }
  if (!manifest.build || manifest.build.configuration !== 'Release' || manifest.build.architecture !== 'arm64' ||
    typeof manifest.build.cmakeVersion !== 'string' || manifest.build.cmakeVersion.length === 0 ||
    typeof manifest.build.compilerVersion !== 'string' || manifest.build.compilerVersion.length === 0) {
    fail('build authority mismatch')
  }
  exactObject(manifest.build.options, WHISPER_BUILD_OPTIONS, 'build options')

  if (!Array.isArray(manifest.files)) fail('manifest files must be an array')
  const entries = new Map()
  for (const entry of manifest.files) {
    if (!entry || typeof entry.path !== 'string' || entries.has(entry.path)) fail('duplicate/invalid manifest file')
    entries.set(entry.path, entry)
  }

  for (const path of WHISPER_REGULAR_FILES) {
    const entry = entries.get(path)
    if (!entry || entry.kind !== 'file' || entry.mode !== '755' ||
      !Number.isSafeInteger(entry.byteLength) || !/^[0-9a-f]{64}$/.test(entry.sha256 ?? '')) {
      fail(`missing/invalid manifest file: ${path}`)
    }
    const absolute = join(runtime, path)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      fail(`missing runtime file: ${path}`)
    }
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o755) fail(`runtime file mode/type mismatch: ${path}`)
    if (stat.size !== entry.byteLength) fail(`byte length mismatch: ${path}`)
    if (sha256File(absolute) !== entry.sha256) fail(`SHA-256 mismatch: ${path}`)
  }

  for (const [path, target] of Object.entries(WHISPER_SYMLINKS)) {
    const entry = entries.get(path)
    if (!entry || entry.kind !== 'symlink' || entry.target !== target) fail(`missing/invalid symlink manifest: ${path}`)
    const absolute = join(runtime, path)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      fail(`missing runtime symlink: ${path}`)
    }
    if (!stat.isSymbolicLink() || readlinkSync(absolute) !== target) fail(`runtime symlink mismatch: ${path}`)
  }

  const expectedNames = [
    ...WHISPER_REGULAR_FILES,
    ...Object.keys(WHISPER_SYMLINKS),
    WHISPER_MANIFEST_NAME
  ].sort()
  const actualNames = readdirSync(runtime).sort()
  const unexpected = actualNames.find((name) => !expectedNames.includes(name))
  if (unexpected) fail(`unexpected runtime entry: ${unexpected}`)
  const missing = expectedNames.find((name) => !actualNames.includes(name))
  if (missing) fail(`missing runtime entry: ${missing}`)
  if (entries.size !== WHISPER_REGULAR_FILES.length + Object.keys(WHISPER_SYMLINKS).length) {
    fail('manifest contains an unexpected file entry')
  }
  return manifest
}

function inspectExecutableRpaths(runtime, path) {
  const absolute = join(runtime, path)
  let output
  try {
    output = execFileSync('/usr/bin/otool', ['-l', absolute], { encoding: 'utf8' })
  } catch (error) {
    fail(`cannot inspect LC_RPATH in ${path}: ${error instanceof Error ? error.message : 'unknown'}`)
  }
  assertPortableMachORpaths(path, parseMachORpaths(output))
}

function smokeWhisperServer(runtime) {
  const path = join(runtime, 'whisper-server')
  const result = spawnSync(path, ['--help'], {
    cwd: runtime,
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL'
  })
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  if (result.error) fail(`whisper-server load smoke failed: ${result.error.message}`)
  if (/Library not loaded|\bdyld\[\d+\]:/i.test(output)) {
    fail(`whisper-server load smoke failed: dyld could not load bundled libraries: ${output}`)
  }
  if (result.status !== 0) {
    fail(`whisper-server load smoke failed: exit=${result.status ?? 'null'} signal=${result.signal ?? 'none'}${output ? `: ${output}` : ''}`)
  }
}

export function verifyWhisperReleaseAssets(root) {
  const manifest = verifyWhisperReleaseAssetLineage(root)
  const runtime = resolve(root, WHISPER_RUNTIME_RELATIVE)
  for (const path of WHISPER_EXECUTABLE_FILES) inspectExecutableRpaths(runtime, path)
  smokeWhisperServer(runtime)
  return manifest
}
