#!/usr/bin/env node
// Driver Info.plist owns the release tuple. This file generates the engine projection.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [plist, mode] = process.argv.slice(2)
if (!plist || (mode !== undefined && mode !== '--check')) throw new Error('usage: sync-ninjamic-release.mjs <driver Info.plist> [--check]')
const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', resolve(plist)], { encoding: 'utf8' }))
const release = { bundleId: info.CFBundleIdentifier, build: info.CFBundleVersion, version: info.CFBundleShortVersionString }
if (Object.values(release).some(value => typeof value !== 'string') || release.bundleId !== 'com.takutsuzuki.ninjamic' || !/^[1-9]\d*$/.test(release.build) || !/^\d+\.\d+\.\d+$/.test(release.version)) throw new Error('invalid NinjaMic release tuple')
const output = resolve(import.meta.dirname, '../src/shared/generated/ninjaMicRelease.json')
const bytes = `${JSON.stringify(release, null, 2)}\n`
if (mode === '--check') {
  if (readFileSync(output, 'utf8') !== bytes) throw new Error('engine NinjaMic release projection differs from driver Info.plist')
} else writeFileSync(output, bytes)
