#!/usr/bin/env node
// WebRTC AEC3 helperは固定arm64 prebuiltを、追跡済みsource/lock/licenseと照合して
// vendor/binへmaterializeする。通常release buildがMesonやnetworkへ依存しない境界。
import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { resolve } from 'node:path'

export const AUDIO_AEC_MANIFEST_SCHEMA_VERSION = 3
export const AUDIO_AEC_PROTOCOL = 'jido.audio-aec.protocol.v1'
export const AUDIO_AEC_BEHAVIOR_MARKERS = Object.freeze([
  AUDIO_AEC_PROTOCOL,
  'audio_aec_failed'
])

const root = resolve(import.meta.dirname, '..')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const AUDIO_AEC_PATHS = Object.freeze({
  cargoToml: 'native/audio-aec/Cargo.toml',
  cargoLock: 'native/audio-aec/Cargo.lock',
  source: 'native/audio-aec/src/main.rs',
  license: 'native/audio-aec/LICENSE',
  thirdPartyNotices: 'native/audio-aec/THIRD_PARTY_NOTICES.txt',
  abseilLicense: 'native/audio-aec/ABSEIL_LICENSE',
  rebuildScript: 'scripts/rebuild-native-audio-aec.mjs',
  mesonLauncher: 'scripts/tooling/audio-aec/meson',
  abseilSource: 'native/audio-aec/vendor/meson-package-cache/abseil-cpp-20240722.0.tar.gz',
  abseilPatch: 'native/audio-aec/vendor/meson-package-cache/abseil-cpp_20240722.0-3_patch.zip',
  prebuilt: 'native/audio-aec/prebuilt/macos-arm64/audio-aec',
  buildReceipt: 'native/audio-aec/prebuilt/macos-arm64/build-receipt.json',
  prebuiltManifest: 'native/audio-aec/prebuilt/macos-arm64/manifest.json',
  binary: 'vendor/bin/audio-aec',
  manifest: 'vendor/bin/audio-aec.build.json'
})

export function materializeAudioAec(base = root) {
  const paths = AUDIO_AEC_PATHS
  const prebuiltManifest = JSON.parse(readFileSync(resolve(base, paths.prebuiltManifest), 'utf8'))
  const expected = {
    cargoTomlSha256: sha256(readFileSync(resolve(base, paths.cargoToml))),
    cargoLockSha256: sha256(readFileSync(resolve(base, paths.cargoLock))),
    sourceSha256: sha256(readFileSync(resolve(base, paths.source))),
    licenseSha256: sha256(readFileSync(resolve(base, paths.license))),
    thirdPartyNoticesSha256: sha256(readFileSync(resolve(base, paths.thirdPartyNotices))),
    abseilLicenseSha256: sha256(readFileSync(resolve(base, paths.abseilLicense))),
    rebuildScriptSha256: sha256(readFileSync(resolve(base, paths.rebuildScript))),
    mesonLauncherSha256: sha256(readFileSync(resolve(base, paths.mesonLauncher))),
    abseilSourceSha256: sha256(readFileSync(resolve(base, paths.abseilSource))),
    abseilPatchSha256: sha256(readFileSync(resolve(base, paths.abseilPatch))),
    buildReceiptSha256: sha256(readFileSync(resolve(base, paths.buildReceipt))),
    binarySha256: sha256(readFileSync(resolve(base, paths.prebuilt)))
  }
  if (prebuiltManifest.schemaVersion !== 2 || prebuiltManifest.artifactId !== 'audio-aec' ||
      prebuiltManifest.target !== 'aarch64-apple-darwin' ||
      prebuiltManifest.protocol !== AUDIO_AEC_PROTOCOL) {
    throw new Error('audio-aec prebuilt manifest owner/target/protocol mismatch')
  }
  for (const [key, value] of Object.entries(expected)) {
    if (prebuiltManifest[key] !== value) throw new Error(`audio-aec prebuilt ${key} mismatch`)
  }
  const binary = readFileSync(resolve(base, paths.prebuilt))
  if (!binary.includes(Buffer.from(expected.sourceSha256))) {
    throw new Error('audio-aec lacks embedded source SHA-256')
  }
  for (const marker of AUDIO_AEC_BEHAVIOR_MARKERS) {
    if (!binary.includes(Buffer.from(marker))) throw new Error(`audio-aec lacks behavior marker: ${marker}`)
  }

  mkdirSync(resolve(base, 'vendor/bin'), { recursive: true })
  const tempBinary = resolve(base, `vendor/bin/.audio-aec-${process.pid}.tmp`)
  const tempManifest = resolve(base, `vendor/bin/.audio-aec-build-${process.pid}.tmp`)
  try {
    copyFileSync(resolve(base, paths.prebuilt), tempBinary)
    chmodSync(tempBinary, 0o755)
    const manifest = {
      schemaVersion: AUDIO_AEC_MANIFEST_SCHEMA_VERSION,
      artifactId: 'audio-aec',
      sourceKind: 'cargo-prebuilt',
      ...paths,
      ...expected,
      target: prebuiltManifest.target,
      minimumMacOS: prebuiltManifest.minimumMacOS,
      protocol: AUDIO_AEC_PROTOCOL,
      dependency: prebuiltManifest.dependency,
      behaviorMarkers: [...AUDIO_AEC_BEHAVIOR_MARKERS]
    }
    writeFileSync(tempManifest, `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(tempBinary, resolve(base, paths.binary))
    renameSync(tempManifest, resolve(base, paths.manifest))
    process.stdout.write(`OK ${paths.binary} source=${expected.sourceSha256} binary=${expected.binarySha256}\n`)
  } finally {
    rmSync(tempBinary, { force: true })
    rmSync(tempManifest, { force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  materializeAudioAec()
}
