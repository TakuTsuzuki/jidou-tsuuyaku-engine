#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const sourceRelative = 'scripts/audio-play.swift'
const binaryRelative = 'vendor/bin/audio-play'
const manifestRelative = 'vendor/bin/audio-play.build.json'
const buildScriptRelative = `scripts/${basename(import.meta.filename)}`
const sourcePath = resolve(root, sourceRelative)
const binaryPath = resolve(root, binaryRelative)
const manifestPath = resolve(root, manifestRelative)
const buildScriptPath = resolve(root, buildScriptRelative)
const placeholder = '__AUDIO_PLAY_SOURCE_SHA256__'
const behaviorMarkers = Object.freeze([
  'fixed NinjaMic nmwd BEGIN identity missing',
  'fixed NinjaMic descriptor FINALIZE failed:',
  'write-receipt-v2'
])
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const source = readFileSync(sourcePath)
const sourceSha256 = sha256(source)
const sourceText = source.toString('utf8')
if (sourceText.split(placeholder).length !== 2) {
  throw new Error(`audio-play source must contain exactly one ${placeholder} placeholder`)
}

mkdirSync(resolve(root, 'vendor/bin'), { recursive: true })
const temporary = mkdtempSync(join(tmpdir(), 'jido-audio-play-build-'))
const mainPath = join(temporary, 'main.swift')
const temporaryBinary = resolve(root, `vendor/bin/.audio-play-${process.pid}.tmp`)
const temporaryManifest = resolve(root, `vendor/bin/.audio-play-build-${process.pid}.tmp`)
try {
  writeFileSync(mainPath, sourceText.replace(placeholder, sourceSha256))
  const compilerVersion = execFileSync('xcrun', ['swiftc', '--version'], { encoding: 'utf8' }).trim()
  execFileSync('xcrun', [
    'swiftc', '-module-cache-path', join(temporary, 'module-cache'), '-O', mainPath, '-o', temporaryBinary
  ], { cwd: root, stdio: 'inherit' })
  chmodSync(temporaryBinary, 0o755)
  const binary = readFileSync(temporaryBinary)
  const magic = binary.subarray(0, 4)
  const machO64 = magic.equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) ||
    magic.equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf]))
  if (!machO64 || !binary.includes(Buffer.from(sourceSha256))) {
    throw new Error('compiled audio-play does not bind its exact source SHA-256')
  }
  for (const marker of behaviorMarkers) {
    if (!binary.includes(Buffer.from(marker))) throw new Error(`compiled audio-play lacks behavior marker: ${marker}`)
  }
  const manifest = {
    schemaVersion: 1,
    artifactId: 'audio-play',
    sourcePath: sourceRelative,
    sourceSha256,
    buildScriptPath: buildScriptRelative,
    buildScriptSha256: sha256(readFileSync(buildScriptPath)),
    binaryPath: binaryRelative,
    binarySha256: sha256(binary),
    compilerVersion,
    behaviorMarkers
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
