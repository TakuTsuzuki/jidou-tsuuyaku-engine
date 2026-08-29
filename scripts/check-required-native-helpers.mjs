#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const rootArg = process.argv.find((arg) => arg.startsWith('--root='))
const root = resolve(rootArg ? rootArg.slice('--root='.length) : process.cwd())
const required = ['vendor/bin/ninjamic-diagnostics', 'vendor/bin/audio-play']
let failed = false

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

for (const relative of required) {
  const path = resolve(root, relative)
  try {
    const stat = statSync(path)
    const magic = readFileSync(path).subarray(0, 4)
    const machO64 = magic.equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) ||
      magic.equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf]))
    if (!stat.isFile() || (stat.mode & 0o111) === 0 || !machO64) throw new Error('not executable Mach-O')
    process.stdout.write(`OK ${relative}\n`)
  } catch (error) {
    process.stderr.write(`NG ${relative}: ${error instanceof Error ? error.message : 'missing'}\n`)
    failed = true
  }
}

try {
  const manifest = JSON.parse(readFileSync(resolve(root, 'vendor/bin/ninjamic-diagnostics.build.json'), 'utf8'))
  const exactMarkers = [
    'device not found'
  ]
  if (manifest.schemaVersion !== 1 || manifest.artifactId !== 'ninjamic-diagnostics' ||
    manifest.sourcePath !== 'scripts/ninjamic-diagnostics.swift' ||
    manifest.buildScriptPath !== 'scripts/build-native-ninjamic-diagnostics.mjs' ||
    manifest.binaryPath !== 'vendor/bin/ninjamic-diagnostics' ||
    JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(exactMarkers)) {
    throw new Error('manifest shape/owner mismatch')
  }
  const source = readFileSync(resolve(root, manifest.sourcePath))
  const buildScript = readFileSync(resolve(root, manifest.buildScriptPath))
  const binary = readFileSync(resolve(root, manifest.binaryPath))
  const sourceSha256 = sha256(source)
  if (manifest.sourceSha256 !== sourceSha256) throw new Error('source SHA-256 mismatch (stale binary)')
  if (manifest.buildScriptSha256 !== sha256(buildScript)) throw new Error('build-script SHA-256 mismatch')
  if (manifest.binarySha256 !== sha256(binary)) throw new Error('binary SHA-256 mismatch')
  if (!binary.includes(Buffer.from(sourceSha256))) throw new Error('binary lacks exact embedded source SHA-256')
  for (const marker of exactMarkers) {
    if (!binary.includes(Buffer.from(marker))) throw new Error(`binary lacks behavior marker: ${marker}`)
  }
  process.stdout.write(`OK vendor/bin/ninjamic-diagnostics.build.json source=${sourceSha256} binary=${manifest.binarySha256}\n`)
} catch (error) {
  process.stderr.write(`NG vendor/bin/ninjamic-diagnostics.build.json: ${error instanceof Error ? error.message : 'missing'}\n`)
  failed = true
}

try {
  const manifest = JSON.parse(readFileSync(resolve(root, 'vendor/bin/audio-play.build.json'), 'utf8'))
  const exactMarkers = [
    'fixed NinjaMic nmwd BEGIN identity missing',
    'fixed NinjaMic descriptor FINALIZE failed:',
    'write-receipt-v2'
  ]
  if (manifest.schemaVersion !== 1 || manifest.artifactId !== 'audio-play' ||
    manifest.sourcePath !== 'scripts/audio-play.swift' ||
    manifest.buildScriptPath !== 'scripts/build-native-audio-play.mjs' ||
    manifest.binaryPath !== 'vendor/bin/audio-play' ||
    JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(exactMarkers)) {
    throw new Error('manifest shape/owner mismatch')
  }
  const source = readFileSync(resolve(root, manifest.sourcePath))
  const buildScript = readFileSync(resolve(root, manifest.buildScriptPath))
  const binary = readFileSync(resolve(root, manifest.binaryPath))
  const sourceSha256 = sha256(source)
  if (manifest.sourceSha256 !== sourceSha256) throw new Error('source SHA-256 mismatch (stale binary)')
  if (manifest.buildScriptSha256 !== sha256(buildScript)) throw new Error('build-script SHA-256 mismatch')
  if (manifest.binarySha256 !== sha256(binary)) throw new Error('binary SHA-256 mismatch')
  if (!binary.includes(Buffer.from(sourceSha256))) throw new Error('binary lacks exact embedded source SHA-256')
  for (const marker of exactMarkers) {
    if (!binary.includes(Buffer.from(marker))) throw new Error(`binary lacks behavior marker: ${marker}`)
  }
  process.stdout.write(`OK vendor/bin/audio-play.build.json source=${sourceSha256} binary=${manifest.binarySha256}\n`)
} catch (error) {
  process.stderr.write(`NG vendor/bin/audio-play.build.json: ${error instanceof Error ? error.message : 'missing'}\n`)
  failed = true
}

if (failed) process.exit(1)
