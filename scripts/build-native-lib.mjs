// P23系譜方式の共通ビルダー。scripts/build-native-<artifactId>.mjs の薄いラッパーから呼ぶ。
// 方式: scripts/<artifactId>.swift を swiftc -O でビルドし、vendor/bin/<artifactId> と
// 系譜manifest vendor/bin/<artifactId>.build.json(source/buildScript/lib/binaryのSHA-256)を
// アトミックに書く。検査は scripts/check-required-native-helpers.mjs が行う。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

export const BUILD_LIB_RELATIVE = 'scripts/build-native-lib.mjs'
export const MANIFEST_SCHEMA_VERSION = 2

// 系譜管理対象ヘルパーの正本テーブル。build側(ラッパー)とcheck側の両方がここを参照する。
// behaviorMarkers は「そのソース世代にしか無い文字列」を選び、古いバイナリの取り違えを検出する:
//   audio-feed / audio-record: T116(d2d761b, 08-26)の --device-uid / UID厳格解決
//   audio-tap: 5e05c06(08-29)の com.takutsuzuki.* aggregate UID 改名
export const NATIVE_HELPERS = Object.freeze({
  'ninjamic-diagnostics': Object.freeze({
    placeholder: '__NINJAMIC_DIAGNOSTICS_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['device not found'])
  }),
  'audio-play': Object.freeze({
    placeholder: '__AUDIO_PLAY_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze([
      'fixed NinjaMic nmwd BEGIN identity missing',
      'fixed NinjaMic descriptor FINALIZE failed:',
      'write-receipt-v2'
    ])
  }),
  'audio-feed': Object.freeze({
    placeholder: null,
    behaviorMarkers: Object.freeze(['--device-uid', 'device UID not found'])
  }),
  'audio-tap': Object.freeze({
    placeholder: null,
    behaviorMarkers: Object.freeze(['com.takutsuzuki.jido-tsuyaku.system-tap.'])
  }),
  'audio-record': Object.freeze({
    placeholder: null,
    behaviorMarkers: Object.freeze(['--device-uid', 'device UID not found'])
  }),
  'fn-listener': Object.freeze({
    placeholder: '__FN_LISTENER_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.fn-listener.lineage.v1'])
  }),
  'audio-setup': Object.freeze({
    placeholder: '__AUDIO_SETUP_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.audio-setup.lineage.v1'])
  }),
  'llm-apple': Object.freeze({
    placeholder: '__LLM_APPLE_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.llm-apple.lineage.v1'])
  }),
  'translate-apple': Object.freeze({
    placeholder: '__TRANSLATE_APPLE_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.translate-apple.lineage.v1'])
  }),
  'tts-apple': Object.freeze({
    placeholder: '__TTS_APPLE_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.tts-apple.lineage.v1'])
  })
})

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/**
 * @param {object} config
 * @param {string} config.artifactId  例 'audio-feed'(source/binary/manifestパスを規約で導出)
 * @param {string} config.buildScriptFilename  ラッパーの import.meta.filename
 * @param {readonly string[]} config.behaviorMarkers  バイナリに必ず含まれる挙動マーカー文字列
 * @param {string | null} [config.placeholder]  ソース内SHA埋め込みプレースホルダ(無いソースはnull)
 */
export function buildNativeHelper({ artifactId, buildScriptFilename, behaviorMarkers, placeholder = null }) {
  const root = resolve(import.meta.dirname, '..')
  const sourceRelative = `scripts/${artifactId}.swift`
  const binaryRelative = `vendor/bin/${artifactId}`
  const manifestRelative = `vendor/bin/${artifactId}.build.json`
  const buildScriptRelative = `scripts/${basename(buildScriptFilename)}`
  const sourcePath = resolve(root, sourceRelative)
  const binaryPath = resolve(root, binaryRelative)
  const manifestPath = resolve(root, manifestRelative)

  const source = readFileSync(sourcePath)
  const sourceSha256 = sha256(source)
  const sourceText = source.toString('utf8')
  if (placeholder !== null && sourceText.split(placeholder).length !== 2) {
    throw new Error(`${artifactId} source must contain exactly one ${placeholder} placeholder`)
  }

  mkdirSync(resolve(root, 'vendor/bin'), { recursive: true })
  const temporary = mkdtempSync(join(tmpdir(), `jido-${artifactId}-build-`))
  const mainPath = join(temporary, 'main.swift')
  const temporaryBinary = resolve(root, `vendor/bin/.${artifactId}-${process.pid}.tmp`)
  const temporaryManifest = resolve(root, `vendor/bin/.${artifactId}-build-${process.pid}.tmp`)
  try {
    writeFileSync(mainPath, placeholder === null ? sourceText : sourceText.replace(placeholder, sourceSha256))
    const compilerVersion = execFileSync('xcrun', ['swiftc', '--version'], { encoding: 'utf8' }).trim()
    execFileSync('xcrun', [
      'swiftc', '-module-cache-path', join(temporary, 'module-cache'), '-O', mainPath, '-o', temporaryBinary
    ], { cwd: root, stdio: 'inherit' })
    chmodSync(temporaryBinary, 0o755)
    const binary = readFileSync(temporaryBinary)
    const magic = binary.subarray(0, 4)
    const machO64 = magic.equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) ||
      magic.equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf]))
    if (!machO64) throw new Error(`compiled ${artifactId} is not a 64-bit Mach-O`)
    if (placeholder !== null && !binary.includes(Buffer.from(sourceSha256))) {
      throw new Error(`compiled ${artifactId} does not bind its exact source SHA-256`)
    }
    for (const marker of behaviorMarkers) {
      if (!binary.includes(Buffer.from(marker))) {
        throw new Error(`compiled ${artifactId} lacks behavior marker: ${marker}`)
      }
    }
    const manifest = {
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      artifactId,
      sourcePath: sourceRelative,
      sourceSha256,
      sourceShaEmbedded: placeholder !== null,
      buildScriptPath: buildScriptRelative,
      buildScriptSha256: sha256(readFileSync(resolve(root, buildScriptRelative))),
      buildLibPath: BUILD_LIB_RELATIVE,
      buildLibSha256: sha256(readFileSync(resolve(root, BUILD_LIB_RELATIVE))),
      binaryPath: binaryRelative,
      binarySha256: sha256(binary),
      compilerVersion,
      behaviorMarkers: [...behaviorMarkers]
    }
    writeFileSync(temporaryManifest, `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(temporaryBinary, binaryPath)
    renameSync(temporaryManifest, manifestPath)
    process.stdout.write(`OK ${binaryRelative} source=${sourceSha256} binary=${manifest.binarySha256}\n`)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
    rmSync(temporaryBinary, { force: true })
    rmSync(temporaryManifest, { force: true })
  }
}

/** NATIVE_HELPERS テーブルのエントリでビルドする(ラッパーの標準入口) */
export function buildNativeHelperById(artifactId, buildScriptFilename) {
  const entry = NATIVE_HELPERS[artifactId]
  if (!entry) throw new Error(`unknown native helper: ${artifactId}`)
  buildNativeHelper({
    artifactId,
    buildScriptFilename,
    behaviorMarkers: entry.behaviorMarkers,
    placeholder: entry.placeholder
  })
}
