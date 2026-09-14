import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const runtimeRelative = 'vendor/whisper.cpp/build/bin'
const regularFiles = [
  'libggml-base.0.18.1.dylib',
  'libggml-blas.0.18.1.dylib',
  'libggml-cpu.0.18.1.dylib',
  'libggml-metal.0.18.1.dylib',
  'libggml.0.18.1.dylib',
  'libwhisper.1.9.2.dylib',
  'whisper-cli',
  'whisper-server'
] as const
const symlinks = {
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
} as const
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

function writeFixture(fixtureRoot: string): string {
  const runtime = join(fixtureRoot, runtimeRelative)
  mkdirSync(runtime, { recursive: true })
  const files = regularFiles.map((path) => {
    const bytes = Buffer.from(`fixture:${path}`)
    writeFileSync(join(runtime, path), bytes)
    chmodSync(join(runtime, path), 0o755)
    return { path, kind: 'file', byteLength: bytes.length, sha256: sha256(bytes), mode: '755' }
  })
  for (const [path, target] of Object.entries(symlinks)) symlinkSync(target, join(runtime, path))
  const manifest = {
    schemaVersion: 1,
    artifactId: 'whisper.cpp-arm64-metal-runtime',
    source: {
      origin: 'https://github.com/ggml-org/whisper.cpp.git',
      commit: '306c88f4d1286aec1bf96e544632897886af5501',
      tag: 'v1.9.2',
      license: 'MIT',
      licenseSha256: '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'
    },
    build: {
      configuration: 'Release',
      architecture: 'arm64',
      cmakeVersion: 'cmake fixture',
      compilerVersion: 'Apple clang fixture',
      options: {
        BUILD_SHARED_LIBS: 'ON',
        CMAKE_OSX_ARCHITECTURES: 'arm64',
        GGML_ACCELERATE: 'ON',
        GGML_BLAS: 'ON',
        GGML_CPU_ARM_ARCH: 'armv8.2-a+dotprod+fp16',
        GGML_METAL: 'ON',
        GGML_NATIVE: 'OFF',
        WHISPER_BUILD_EXAMPLES: 'ON',
        WHISPER_BUILD_SERVER: 'ON'
      }
    },
    files: [
      ...files,
      ...Object.entries(symlinks).map(([path, target]) => ({ path, kind: 'symlink', target }))
    ].sort((a, b) => a.path.localeCompare(b.path))
  }
  const manifestPath = join(runtime, 'jido-whisper-release-assets.json')
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return manifestPath
}

describe('clean release whisper.cpp asset materialization', () => {
  it('T130 LC_RPATH解析は絶対pathを拒否し、@loader_pathを必須にする', async () => {
    const { assertPortableMachORpaths, parseMachORpaths } = await import('../scripts/whisper-release-assets-lib.mjs')
    const temporaryBuild = '/private/var/folders/example with spaces/jido-whisper-release-build-123/build/bin'
    const otool = [
      'Load command 12',
      '          cmd LC_LOAD_DYLIB',
      '      cmdsize 64',
      '         name /usr/lib/libc++.1.dylib (offset 24)',
      'Load command 13',
      '          cmd LC_RPATH',
      '      cmdsize 120',
      `         path ${temporaryBuild} (offset 12)`,
      'Load command 14',
      '          cmd LC_RPATH',
      '      cmdsize 40',
      '         path @loader_path (offset 12)'
    ].join('\n')

    const rpaths = parseMachORpaths(otool)
    expect(rpaths).toEqual([temporaryBuild, '@loader_path'])
    expect(() => assertPortableMachORpaths('whisper-server', rpaths)).toThrow(temporaryBuild)
    expect(() => assertPortableMachORpaths('whisper-server', ['@loader_path'])).not.toThrow()
    expect(() => assertPortableMachORpaths('whisper-server', ['@loader_path/../Frameworks'])).not.toThrow()
    expect(() => assertPortableMachORpaths('whisper-server', [])).toThrow('@loader_path')
  })

  it('build/preflightがpinned local source materializerとlineage checkerを必ず通す', () => {
    const build = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    const preflight = readFileSync(join(root, 'scripts/preflight-dist.sh'), 'utf8')
    expect(build).not.toContain('materialize-whisper-release-assets.mjs')
    expect(preflight).not.toContain('check-whisper-release-assets.mjs')
  })

  it('exact source authority・runtime setのpositiveを通し、missing/stale/extraを拒否する', async () => {
    const { verifyWhisperReleaseAssetLineage } = await import('../scripts/whisper-release-assets-lib.mjs')
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'jido-whisper-assets-'))
    try {
      const manifestPath = writeFixture(fixtureRoot)
      expect(() => verifyWhisperReleaseAssetLineage(fixtureRoot)).not.toThrow()

      const server = join(fixtureRoot, runtimeRelative, 'whisper-server')
      const originalServer = readFileSync(server)
      const mutatedServer = Buffer.from(originalServer)
      mutatedServer[mutatedServer.length - 1] ^= 1
      writeFileSync(server, mutatedServer)
      expect(() => verifyWhisperReleaseAssetLineage(fixtureRoot)).toThrow('SHA-256 mismatch')

      writeFileSync(server, originalServer)
      chmodSync(server, 0o755)
      unlinkSync(server)
      expect(() => verifyWhisperReleaseAssetLineage(fixtureRoot)).toThrow('missing runtime file: whisper-server')

      writeFileSync(server, originalServer)
      chmodSync(server, 0o755)
      writeFileSync(join(fixtureRoot, runtimeRelative, 'unreviewed.dylib'), 'extra')
      expect(() => verifyWhisperReleaseAssetLineage(fixtureRoot)).toThrow('unexpected runtime entry: unreviewed.dylib')

      rmSync(join(fixtureRoot, runtimeRelative, 'unreviewed.dylib'))
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      manifest.source.commit = '0'.repeat(40)
      writeFileSync(manifestPath, JSON.stringify(manifest))
      expect(() => verifyWhisperReleaseAssetLineage(fixtureRoot)).toThrow('source authority mismatch')
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })
})
