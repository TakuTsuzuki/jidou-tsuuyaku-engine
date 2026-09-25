// 署名・公証済み NinjaMic.pkg の同梱を維持してよいかを、drivers の差分が pkg の入力に当たるかで決める。
// pkg の中身は mac/scripts/package.sh が作るドライバ bundle(mac/ninjamic ほか)と mac/pkg-scripts だけ。
// 文書と、ビルド・署名の手順(mac/scripts/**)が参照しない試験ハーネスは入力ではない。
// 判定できない場所は入力として扱う(作り直しを要求する側へ倒す)。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const HARNESS_REFERENCE = /mac\/harness\/[A-Za-z0-9._/-]+/gu

/** 手順の本文から `mac/harness/<file>` への参照を集める(ハーネスの一覧を手で持たない) */
export function referencedHarnessFiles(scriptTexts) {
  const referenced = new Set()
  for (const text of scriptTexts) for (const match of text.matchAll(HARNESS_REFERENCE)) referenced.add(match[0])
  return referenced
}

/** drivers の mac/scripts 配下(ビルド・pkg・署名の手順)の本文 */
export function readReleaseScriptTexts(driversRoot) {
  return readdirSync(join(driversRoot, 'mac/scripts'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath ?? entry.path, entry.name), 'utf8'))
}

const outsidePackage = (path, referencedHarness) =>
  path.startsWith('docs/') ||
  /^[^/]+\.md$/u.test(path) ||
  (path.startsWith('mac/harness/') && !referencedHarness.has(path))

/** 変更のうち pkg の入力に当たるもの。空なら署名済み pkg はそのまま同梱してよい */
export function packageAffectingChanges(changedPaths, referencedHarness) {
  return changedPaths.filter((path) => !outsidePackage(path, referencedHarness))
}
