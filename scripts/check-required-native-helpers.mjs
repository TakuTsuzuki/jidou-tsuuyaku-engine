#!/usr/bin/env node
// 配布必須ネイティブヘルパーの存在・系譜(P23方式)検査。
// 1) 各ヘルパーが実行可能なMach-Oであること
// 2) 系譜manifest(vendor/bin/<id>.build.json)が現ソース・ビルドスクリプト・バイナリと一致すること
//    (ソースSHA不一致=stale binaryを配布前に落とす。監査発見F-4の再発防止)
// 3) vendor/bin配下の全Mach-Oの minos が app の minimumSystemVersion 以下であること
//    (監査発見F-1=minos 26.0ヘルパーをLSMinimumSystemVersion 12.0のappが同梱、の再発防止をクラスで塞ぐ)
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { BUILD_LIB_RELATIVE, MANIFEST_SCHEMA_VERSION, NATIVE_HELPERS } from './build-native-lib.mjs'
import {
  AUDIO_AEC_BEHAVIOR_MARKERS,
  AUDIO_AEC_MANIFEST_SCHEMA_VERSION,
  AUDIO_AEC_PATHS,
  AUDIO_AEC_PROTOCOL
} from './build-native-audio-aec.mjs'

const rootArg = process.argv.find((arg) => arg.startsWith('--root='))
const root = resolve(rootArg ? rootArg.slice('--root='.length) : process.cwd())
let failed = false

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fail = (label, error) => {
  process.stderr.write(`NG ${label}: ${error instanceof Error ? error.message : 'missing'}\n`)
  failed = true
}
const isMachO = (bytes) => {
  if (bytes.length < 4) return false
  const magic = bytes.subarray(0, 4)
  return magic.equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) ||
    magic.equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf])) ||
    magic.equals(Buffer.from([0xca, 0xfe, 0xba, 0xbe])) ||
    magic.equals(Buffer.from([0xbe, 0xba, 0xfe, 0xca]))
}

for (const [artifactId, expected] of Object.entries(NATIVE_HELPERS)) {
  const binaryRelative = `vendor/bin/${artifactId}`
  try {
    const stat = statSync(resolve(root, binaryRelative))
    const binary = readFileSync(resolve(root, binaryRelative))
    if (!stat.isFile() || (stat.mode & 0o111) === 0 || !isMachO(binary)) throw new Error('not executable Mach-O')
    process.stdout.write(`OK ${binaryRelative}\n`)
  } catch (error) {
    fail(binaryRelative, error)
  }

  const manifestRelative = `vendor/bin/${artifactId}.build.json`
  try {
    const manifest = JSON.parse(readFileSync(resolve(root, manifestRelative), 'utf8'))
    if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION || manifest.artifactId !== artifactId ||
      manifest.sourcePath !== `scripts/${artifactId}.swift` ||
      manifest.buildScriptPath !== `scripts/build-native-${artifactId}.mjs` ||
      manifest.buildLibPath !== BUILD_LIB_RELATIVE ||
      manifest.binaryPath !== binaryRelative ||
      manifest.sourceShaEmbedded !== (expected.placeholder !== null) ||
      manifest.embeddedInfoPlist !== (typeof expected.embeddedInfoPlist === 'string') ||
      JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(expected.behaviorMarkers)) {
      throw new Error('manifest shape/owner mismatch')
    }
    const source = readFileSync(resolve(root, manifest.sourcePath))
    const buildScript = readFileSync(resolve(root, manifest.buildScriptPath))
    const buildLib = readFileSync(resolve(root, manifest.buildLibPath))
    const binary = readFileSync(resolve(root, manifest.binaryPath))
    const sourceSha256 = sha256(source)
    if (manifest.sourceSha256 !== sourceSha256) throw new Error('source SHA-256 mismatch (stale binary)')
    if (manifest.buildScriptSha256 !== sha256(buildScript)) throw new Error('build-script SHA-256 mismatch')
    if (manifest.buildLibSha256 !== sha256(buildLib)) throw new Error('build-lib SHA-256 mismatch')
    if (manifest.binarySha256 !== sha256(binary)) throw new Error('binary SHA-256 mismatch')
    if (manifest.sourceShaEmbedded && !binary.includes(Buffer.from(sourceSha256))) {
      throw new Error('binary lacks exact embedded source SHA-256')
    }
    for (const marker of expected.behaviorMarkers) {
      if (!binary.includes(Buffer.from(marker))) throw new Error(`binary lacks behavior marker: ${marker}`)
    }
    process.stdout.write(`OK ${manifestRelative} source=${sourceSha256} binary=${manifest.binarySha256}\n`)
  } catch (error) {
    fail(manifestRelative, error)
  }
}

// WebRTC AEC3はRust/Cargoの固定prebuiltで、Swift helperとは異なるschemaを持つ。
// 同じ配布境界でsource/lock/license/prebuilt/実配置bytesをすべて再照合する。
try {
  const manifest = JSON.parse(readFileSync(resolve(root, AUDIO_AEC_PATHS.manifest), 'utf8'))
  const prebuiltManifest = JSON.parse(
    readFileSync(resolve(root, AUDIO_AEC_PATHS.prebuiltManifest), 'utf8')
  )
  if (manifest.schemaVersion !== AUDIO_AEC_MANIFEST_SCHEMA_VERSION ||
      manifest.artifactId !== 'audio-aec' || manifest.sourceKind !== 'cargo-prebuilt' ||
      manifest.protocol !== AUDIO_AEC_PROTOCOL ||
      JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(AUDIO_AEC_BEHAVIOR_MARKERS)) {
    throw new Error('manifest shape/owner mismatch')
  }
  for (const key of Object.keys(AUDIO_AEC_PATHS)) {
    if (manifest[key] !== AUDIO_AEC_PATHS[key]) throw new Error(`${key} path mismatch`)
  }
  const hashes = {
    cargoTomlSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.cargoToml))),
    cargoLockSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.cargoLock))),
    sourceSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.source))),
    licenseSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.license))),
    thirdPartyNoticesSha256: sha256(
      readFileSync(resolve(root, AUDIO_AEC_PATHS.thirdPartyNotices))
    ),
    abseilLicenseSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.abseilLicense))),
    rebuildScriptSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.rebuildScript))),
    mesonLauncherSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.mesonLauncher))),
    abseilSourceSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.abseilSource))),
    abseilPatchSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.abseilPatch))),
    buildReceiptSha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.buildReceipt))),
    binarySha256: sha256(readFileSync(resolve(root, AUDIO_AEC_PATHS.binary)))
  }
  if (prebuiltManifest.schemaVersion !== 2 || prebuiltManifest.artifactId !== 'audio-aec' ||
      prebuiltManifest.protocol !== AUDIO_AEC_PROTOCOL) {
    throw new Error('prebuilt manifest owner/protocol mismatch')
  }
  for (const [key, value] of Object.entries(hashes)) {
    if (manifest[key] !== value || prebuiltManifest[key] !== value) {
      throw new Error(`${key} mismatch`)
    }
  }
  const binary = readFileSync(resolve(root, AUDIO_AEC_PATHS.binary))
  if ((statSync(resolve(root, AUDIO_AEC_PATHS.binary)).mode & 0o111) === 0 || !isMachO(binary)) {
    throw new Error('not executable Mach-O')
  }
  for (const marker of AUDIO_AEC_BEHAVIOR_MARKERS) {
    if (!binary.includes(Buffer.from(marker))) throw new Error(`binary lacks behavior marker: ${marker}`)
  }
  if (!binary.includes(Buffer.from(hashes.sourceSha256))) {
    throw new Error('binary lacks exact embedded source SHA-256')
  }
  const receipt = JSON.parse(readFileSync(resolve(root, AUDIO_AEC_PATHS.buildReceipt), 'utf8'))
  if (receipt.schemaVersion !== 1 || receipt.artifactId !== 'audio-aec' ||
      receipt.target !== 'aarch64-apple-darwin' || receipt.sourceShaEmbedded !== true ||
      receipt.buildCommand !== 'cargo build --release --locked --offline --target aarch64-apple-darwin' ||
      receipt.meson !== '1.9.0' || receipt.binaryArchitectures !== 'arm64' ||
      receipt.minimumMacOS !== prebuiltManifest.minimumMacOS ||
      typeof receipt.ninja !== 'string' || receipt.ninja.length === 0) {
    throw new Error('build receipt shape/toolchain mismatch')
  }
  for (const key of [
    'cargoTomlSha256', 'cargoLockSha256', 'sourceSha256', 'licenseSha256',
    'thirdPartyNoticesSha256', 'abseilLicenseSha256', 'rebuildScriptSha256',
    'mesonLauncherSha256', 'abseilSourceSha256', 'abseilPatchSha256', 'binarySha256'
  ]) {
    if (receipt[key] !== hashes[key]) throw new Error(`build receipt ${key} mismatch`)
  }
  process.stdout.write(
    `OK ${AUDIO_AEC_PATHS.manifest} source=${hashes.sourceSha256} binary=${hashes.binarySha256}\n`
  )
} catch (error) {
  fail(AUDIO_AEC_PATHS.manifest, error)
}

// --- 検査3: vendor/bin全Mach-Oの deployment target(minos)がappの下限OSを超えないこと ---
const parseVersion = (text) => text.split('.').map((part) => Number.parseInt(part, 10) || 0)
const versionLte = (a, b) => {
  const [av, bv] = [parseVersion(a), parseVersion(b)]
  for (let i = 0; i < Math.max(av.length, bv.length); i += 1) {
    const [x, y] = [av[i] ?? 0, bv[i] ?? 0]
    if (x !== y) return x < y
  }
  return true
}
// 正はpackage.jsonのbuild.mac.minimumSystemVersion。未設定の間は26.0想定(統合者が26.0を設定中)
let appMinimum = '26.0'
try {
  const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  const configured = packageJson?.build?.mac?.minimumSystemVersion
  if (typeof configured === 'string' && configured.length > 0) appMinimum = configured
} catch {
  // package.jsonが無いroot(展開済み配布物など)は既定26.0のまま検査する
}
try {
  const entries = readdirSync(resolve(root, 'vendor/bin'))
  let checked = 0
  for (const name of entries.sort()) {
    const path = resolve(root, 'vendor/bin', name)
    let head
    try {
      if (!statSync(path).isFile()) continue
      head = readFileSync(path)
    } catch {
      continue
    }
    if (!isMachO(head)) continue
    checked += 1
    const load = execFileSync('xcrun', ['otool', '-l', path], { encoding: 'utf8' })
    const versions = [
      ...[...load.matchAll(/\bminos ([0-9][0-9.]*)/g)].map((match) => match[1]),
      ...[...load.matchAll(/LC_VERSION_MIN_MACOSX[\s\S]*?\bversion ([0-9][0-9.]*)/g)].map((match) => match[1])
    ]
    if (versions.length === 0) {
      fail(`vendor/bin/${name}`, new Error('no LC_BUILD_VERSION/LC_VERSION_MIN_MACOSX minos found'))
      continue
    }
    const over = versions.filter((version) => !versionLte(version, appMinimum))
    if (over.length > 0) {
      fail(`vendor/bin/${name}`, new Error(`minos ${over.join(',')} exceeds app minimumSystemVersion ${appMinimum}`))
    } else {
      process.stdout.write(`OK vendor/bin/${name} minos<=${appMinimum} (${versions.join(',')})\n`)
    }
  }
  if (checked === 0) throw new Error('no Mach-O found under vendor/bin')
} catch (error) {
  fail('vendor/bin minos scan', error)
}

if (failed) process.exit(1)
