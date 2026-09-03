#!/usr/bin/env node
// S62: audio-aec prebuiltをclean Cargo targetからoffline生成し、source埋込みと
// toolchain/build receiptを同時に更新する。release用prebuiltの唯一生成経路。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const root = resolve(import.meta.dirname, '..')
const sourcePath = join(root, 'native/audio-aec/src/main.rs')
const cargoTomlPath = join(root, 'native/audio-aec/Cargo.toml')
const cargoLockPath = join(root, 'native/audio-aec/Cargo.lock')
const licensePath = join(root, 'native/audio-aec/LICENSE')
const noticesPath = join(root, 'native/audio-aec/THIRD_PARTY_NOTICES.txt')
const abseilLicensePath = join(root, 'native/audio-aec/ABSEIL_LICENSE')
const rebuildScriptPath = join(root, 'scripts/rebuild-native-audio-aec.mjs')
const mesonLauncherPath = join(root, 'scripts/tooling/audio-aec/meson')
const abseilSourcePath = join(root, 'native/audio-aec/vendor/meson-package-cache/abseil-cpp-20240722.0.tar.gz')
const abseilPatchPath = join(root, 'native/audio-aec/vendor/meson-package-cache/abseil-cpp_20240722.0-3_patch.zip')
const mesonPackageCacheDir = join(root, 'native/audio-aec/vendor/meson-package-cache')
const prebuiltPath = join(root, 'native/audio-aec/prebuilt/macos-arm64/audio-aec')
const receiptPath = join(root, 'native/audio-aec/prebuilt/macos-arm64/build-receipt.json')
const manifestPath = join(root, 'native/audio-aec/prebuilt/macos-arm64/manifest.json')
const meson = process.env.JIDO_MESON_BIN ?? 'meson'
const ninja = process.env.JIDO_NINJA_BIN ?? 'ninja'
const mesonPythonPath = process.env.JIDO_MESON_PYTHONPATH
const EXPECTED_MESON = '1.9.0'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const output = (command, args, env = process.env) => execFileSync(command, args, {
  cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
}).trim()

const toolEnv = {
  ...process.env,
  ...(mesonPythonPath ? { PYTHONPATH: mesonPythonPath } : {})
}
const mesonVersion = output(meson, ['--version'], toolEnv)
if (mesonVersion !== EXPECTED_MESON) {
  throw new Error(`Meson ${EXPECTED_MESON} required, received ${mesonVersion}`)
}
const ninjaVersion = output(ninja, ['--version'], toolEnv)
const sourceSha256 = sha256(readFileSync(sourcePath))
const cargoTomlSha256 = sha256(readFileSync(cargoTomlPath))
const cargoLockSha256 = sha256(readFileSync(cargoLockPath))
const licenseSha256 = sha256(readFileSync(licensePath))
const thirdPartyNoticesSha256 = sha256(readFileSync(noticesPath))
const abseilLicenseSha256 = sha256(readFileSync(abseilLicensePath))
const rebuildScriptSha256 = sha256(readFileSync(rebuildScriptPath))
const mesonLauncherSha256 = sha256(readFileSync(mesonLauncherPath))
const abseilSourceSha256 = sha256(readFileSync(abseilSourcePath))
const abseilPatchSha256 = sha256(readFileSync(abseilPatchPath))
const targetDir = mkdtempSync(join(tmpdir(), 'jido-audio-aec-target-'))
const env = {
  ...toolEnv,
  PATH: `${dirname(meson)}:${dirname(ninja)}:${process.env.PATH ?? ''}`,
  CARGO_TARGET_DIR: targetDir,
  JIDO_AEC_SOURCE_SHA256: sourceSha256,
  MESON_PACKAGE_CACHE_DIR: mesonPackageCacheDir
}

try {
  execFileSync('cargo', [
    'build', '--manifest-path', cargoTomlPath, '--release', '--locked', '--offline',
    '--target', 'aarch64-apple-darwin'
  ], { cwd: root, env, stdio: 'inherit' })
  const built = [
    join(targetDir, 'aarch64-apple-darwin/release/jido-audio-aec'),
    join(targetDir, 'release/jido-audio-aec')
  ].find((candidate) => existsSync(candidate))
  if (!built) throw new Error('rebuilt audio-aec output missing from clean Cargo target')
  const binary = readFileSync(built)
  if (!binary.includes(Buffer.from(sourceSha256))) {
    throw new Error('rebuilt audio-aec lacks embedded source SHA-256')
  }
  copyFileSync(built, prebuiltPath)
  chmodSync(prebuiltPath, 0o755)
  const binarySha256 = sha256(binary)
  const binaryArchitectures = output('lipo', ['-archs', built], env)
  if (binaryArchitectures !== 'arm64') {
    throw new Error(`rebuilt audio-aec architecture mismatch: ${binaryArchitectures}`)
  }
  const loadCommands = output('xcrun', ['otool', '-l', built], env)
  const minimumMacOS = /\bminos ([0-9][0-9.]*)/.exec(loadCommands)?.[1]
  if (!minimumMacOS) throw new Error('rebuilt audio-aec lacks LC_BUILD_VERSION minos')
  const receipt = {
    schemaVersion: 1,
    artifactId: 'audio-aec',
    target: 'aarch64-apple-darwin',
    buildCommand: 'cargo build --release --locked --offline --target aarch64-apple-darwin',
    sourceShaEmbedded: true,
    sourceSha256,
    cargoTomlSha256,
    cargoLockSha256,
    licenseSha256,
    thirdPartyNoticesSha256,
    abseilLicenseSha256,
    rebuildScriptSha256,
    mesonLauncherSha256,
    abseilSourceSha256,
    abseilPatchSha256,
    binarySha256,
    binaryArchitectures,
    minimumMacOS,
    rustc: output('rustc', ['-vV'], env),
    cargo: output('cargo', ['--version'], env),
    meson: mesonVersion,
    ninja: ninjaVersion,
    macosSdk: output('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], env),
    clang: output('xcrun', ['clang', '--version'], env).split('\n')[0]
  }
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
  const buildReceiptSha256 = sha256(readFileSync(receiptPath))
  const manifest = {
    schemaVersion: 2,
    artifactId: 'audio-aec',
    target: 'aarch64-apple-darwin',
    minimumMacOS,
    cargoTomlSha256,
    cargoLockSha256,
    sourceSha256,
    licenseSha256,
    thirdPartyNoticesSha256,
    abseilLicenseSha256,
    rebuildScriptSha256,
    mesonLauncherSha256,
    abseilSourceSha256,
    abseilPatchSha256,
    buildReceiptSha256,
    binarySha256,
    protocol: 'jido.audio-aec.protocol.v1',
    dependency: 'webrtc-audio-processing=2.1.0',
    buildMode: 'cargo --release --locked --offline; bundled WebRTC AEC3'
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  process.stdout.write(`OK audio-aec source=${sourceSha256} binary=${binarySha256} receipt=${buildReceiptSha256}\n`)
} finally {
  rmSync(targetDir, { recursive: true, force: true })
}
