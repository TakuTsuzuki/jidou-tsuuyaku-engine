#!/usr/bin/env node
// Check actual signed or unsigned package bytes against the generated engine expectation.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const expected = JSON.parse(readFileSync(join(root, 'src/shared/generated/ninjaMicRelease.json'), 'utf8'))
export function assertNinjaMicPackageRelease(packagePath) {
  const directory = mkdtempSync(join(tmpdir(), 'ninjamic-release-check-'))
  try {
    const expanded = join(directory, 'expanded')
    execFileSync('/usr/sbin/pkgutil', ['--expand-full', resolve(packagePath), expanded], { stdio: 'pipe' })
    const xml = key => execFileSync('/usr/bin/xmllint', ['--xpath', `string(/pkg-info/@${key})`, join(expanded, 'PackageInfo')], { encoding: 'utf8' }).trim()
    if (xml('identifier') !== expected.bundleId || xml('version') !== expected.version || xml('install-location') !== '/') throw new Error('NinjaMic package release differs from engine expectation')
    for (const path of [
      'Payload/Library/Audio/Plug-Ins/HAL/NinjaMic.driver/Contents/Info.plist', 'Scripts/target.plist'
    ]) {
      const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(expanded, path)], { encoding: 'utf8' }))
      if (info.CFBundleIdentifier !== expected.bundleId || info.CFBundleVersion !== expected.build || info.CFBundleShortVersionString !== expected.version) throw new Error(`NinjaMic payload/installer release differs from engine expectation: ${path}`)
    }
    return expected
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('usage: check-ninjamic-release.mjs [package path]')
  const result = assertNinjaMicPackageRelease(process.argv[2] ?? join(root, 'vendor/drivers/NinjaMic.pkg'))
  process.stdout.write(`OK NinjaMic release ${result.version} / build ${result.build}\n`)
}
