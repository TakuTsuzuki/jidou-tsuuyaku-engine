/**
 * 署名・公証済み NinjaMic.pkg(schemaVersion 2)を、作った drivers commit 以降の差分があっても同梱し続けてよいか。
 * pkg の中身はドライバ bundle(mac/ninjamic から build.sh)と mac/pkg-scripts だけ。文書と、ビルド・署名の手順が
 * 参照しない試験ハーネスの変更では作り直さない。2026-09-23 21:55 のハーネス追加(client-lifecycle writer-exit)以降、
 * `docs/` 以外を全部ソース扱いする旧規則で Personal の配布ビルドが常に止まっていた(2026-09-25 OWNER 実行)。
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageAffectingChanges, readReleaseScriptTexts, referencedHarnessFiles } from '../scripts/ninjamic-pkg-inputs.mjs'

const RELEASE_SCRIPT = 'codesign "$bundle"\n/usr/bin/xcrun swift "$repo_root/mac/harness/verify-plugin-factory.swift" "$out"\n'

describe('署名済み NinjaMic.pkg の入力に当たる drivers の変更', () => {
  it('文書・参照されないハーネス・コンパイル生成物は pkg の入力に数えない(2026-09-25 に止まった 7 件)', () => {
    const referenced = referencedHarnessFiles([RELEASE_SCRIPT])
    expect(packageAffectingChanges([
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'README.md',
      'docs/COMPATIBILITY.md',
      'mac/harness/__pycache__/real-hal-soak-report.cpython-312.pyc',
      'mac/harness/client-lifecycle.c',
      'mac/harness/real-hal-soak-report.py',
      'mac/harness/run-client-lifecycle.sh'
    ], referenced)).toEqual([])
  })

  it('ドライバのソース・pkg スクリプト・ビルド手順・署名手順が参照するハーネスは入力に数える', () => {
    const referenced = referencedHarnessFiles([RELEASE_SCRIPT])
    expect(packageAffectingChanges([
      'mac/ninjamic/src/lib.rs',
      'mac/ninjamic/Cargo.toml',
      'mac/pkg-scripts/preinstall',
      'mac/scripts/package.sh',
      'mac/NinjaMic.driver.skel/Contents/Info.plist',
      'mac/harness/verify-plugin-factory.swift',
      'mac/docs/NOTES.md'
    ], referenced)).toEqual([
      'mac/ninjamic/src/lib.rs',
      'mac/ninjamic/Cargo.toml',
      'mac/pkg-scripts/preinstall',
      'mac/scripts/package.sh',
      'mac/NinjaMic.driver.skel/Contents/Info.plist',
      'mac/harness/verify-plugin-factory.swift',
      'mac/docs/NOTES.md'
    ])
  })

  it('手順の中の参照だけを拾う(ハーネスの一覧を手で持たない)', () => {
    expect([...referencedHarnessFiles([RELEASE_SCRIPT, 'swift mac/harness/a.swift; ./mac/harness/b-c.sh'])].sort())
      .toEqual(['mac/harness/a.swift', 'mac/harness/b-c.sh', 'mac/harness/verify-plugin-factory.swift'])
  })

  const drivers = resolve(process.cwd(), '../drivers')
  it.skipIf(!existsSync(resolve(drivers, 'mac/scripts')))('実 drivers の署名手順は verify-plugin-factory.swift を参照している', () => {
    expect(referencedHarnessFiles(readReleaseScriptTexts(drivers)).has('mac/harness/verify-plugin-factory.swift')).toBe(true)
  })
})
