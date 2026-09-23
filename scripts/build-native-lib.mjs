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
  'stt-apple': Object.freeze({
    placeholder: '__STT_APPLE_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.stt-apple.streaming-v6']),
    embeddedInfoPlist: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.takutsuzuki.jido-tsuyaku.stt-apple</string>
<key>CFBundleName</key><string>JidoSpeechAnalyzer</string>
<key>NSSpeechRecognitionUsageDescription</key>
<string>会議音声を端末上でリアルタイム文字起こしするため、音声認識を使用します。</string>
</dict></plist>`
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
  }),
  'calendar-apple': Object.freeze({
    placeholder: '__CALENDAR_APPLE_SOURCE_SHA256__',
    behaviorMarkers: Object.freeze(['jido.native.calendar-apple.lineage.v1']),
    // S73: EventKit の許可ダイアログは responsible process の usage description を要求する。
    // 開発起動(Electron dev)でも helper 自身が持てるよう stt-apple と同じく __info_plist を埋め込む。
    embeddedInfoPlist: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.takutsuzuki.jido-tsuyaku.calendar-apple</string>
<key>CFBundleName</key><string>JidoCalendar</string>
<key>NSCalendarsFullAccessUsageDescription</key>
<string>会議の時間帯と議事録を「自動通訳くん」カレンダーの予定として残すため、カレンダーへのアクセスを使用します。既存の予定は変更しません。</string>
<key>NSContactsUsageDescription</key>
<string>予定の出席者に名前が無いとき、メールアドレスから連絡先の名前を引いて議事録の参加者・話者に使います。連絡先は変更しません。</string>
</dict></plist>`
  })
})

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/**
 * @param {object} config
 * @param {string} config.artifactId  例 'audio-feed'(source/binary/manifestパスを規約で導出)
 * @param {string} config.buildScriptFilename  ラッパーの import.meta.filename
 * @param {readonly string[]} config.behaviorMarkers  バイナリに必ず含まれる挙動マーカー文字列
 * @param {string | null} [config.placeholder]  ソース内SHA埋め込みプレースホルダ(無いソースはnull)
 * @param {string | null} [config.embeddedInfoPlist] CLIヘルパー自身に必要なInfo.plistセクション
 */
export function buildNativeHelper({
  artifactId, buildScriptFilename, behaviorMarkers, placeholder = null, embeddedInfoPlist = null
}) {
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
  const infoPlistPath = join(temporary, 'Info.plist')
  const temporaryBinary = resolve(root, `vendor/bin/.${artifactId}-${process.pid}.tmp`)
  const temporaryManifest = resolve(root, `vendor/bin/.${artifactId}-build-${process.pid}.tmp`)
  try {
    writeFileSync(mainPath, placeholder === null ? sourceText : sourceText.replace(placeholder, sourceSha256))
    if (embeddedInfoPlist !== null) writeFileSync(infoPlistPath, embeddedInfoPlist)
    const compilerVersion = execFileSync('xcrun', ['swiftc', '--version'], { encoding: 'utf8' }).trim()
    const compileArgs = [
      'swiftc', '-module-cache-path', join(temporary, 'module-cache'), '-O', mainPath,
      ...(embeddedInfoPlist === null ? [] : [
        '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist',
        '-Xlinker', infoPlistPath
      ]),
      '-o', temporaryBinary
    ]
    execFileSync('xcrun', compileArgs, { cwd: root, stdio: 'inherit' })
    if (embeddedInfoPlist !== null) {
      // Re-sign after adding __info_plist so the usage-description slot is bound.
      // The distribution signer replaces this ad-hoc signature later.
      execFileSync('codesign', ['--force', '--sign', '-', temporaryBinary], {
        cwd: root,
        stdio: 'inherit'
      })
    }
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
      embeddedInfoPlist: embeddedInfoPlist !== null,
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
    placeholder: entry.placeholder,
    embeddedInfoPlist: entry.embeddedInfoPlist ?? null
  })
}
