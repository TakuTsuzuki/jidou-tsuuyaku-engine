#!/usr/bin/env node

/**
 * engine の check:docs 入口。実体は製品ルートの scripts/check-docs.mjs(正本はそちら)。
 *
 * 前提(CORE-0b): 文書間リンクは「3リポジトリが製品ルート直下の兄弟」という物理配置で
 * 解決される。mainツリー(製品ルート直下の engine/)ではその配置が成立するので正本を直接実行する。
 * git worktree(.claude/worktrees/* 等)はその配置に居ないため、そのまま実行すると
 * MODULE_NOT_FOUND になるか、worktree側の文書が検査対象から漏れる。そこで worktree では
 * 合成ルート(root/server/drivers文書=mainツリー、engine文書=このツリー)を symlink で組み、
 * DOC_CHECK_ROOT 越しに正本を実行する。
 *
 * 正本の walk() は symlink されたディレクトリを辿らないので、合成ルートはディレクトリを実体で
 * 作りファイルだけ symlink する(link farm)。検査対象(scanRoots+contracts)だけを組むため、
 * それ以外への .md/.json/.yaml リンクが将来増えたら farm 対象に足すこと。
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const engineDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function isProductRoot(dir) {
  return existsSync(join(dir, 'scripts/check-docs.mjs')) && existsSync(join(dir, 'DOCS.md'))
}

function run(checkerPath, env) {
  const result = spawnSync(process.execPath, [checkerPath], { stdio: 'inherit', env })
  return result.status ?? 1
}

// mainツリー: 親が製品ルートなら兄弟配置が成立している。正本をそのまま実行
if (isProductRoot(dirname(engineDir))) {
  process.exit(run(join(dirname(engineDir), 'scripts/check-docs.mjs'), process.env))
}

// worktree: 祖先から製品ルートを探す(実配置は <製品ルート>/engine/.claude/worktrees/<name>)
let productRoot = null
for (let dir = dirname(engineDir); dirname(dir) !== dir; dir = dirname(dir)) {
  if (isProductRoot(dir)) { productRoot = dir; break }
}
if (!productRoot) {
  console.error('FAIL: 製品ルート(DOCS.md + scripts/check-docs.mjs)が祖先ディレクトリに見つからない。')
  console.error('  mainツリー(製品ルート直下の engine/)から npm run check:docs を実行してください。')
  process.exit(1)
}

// ディレクトリは実体、ファイルは symlink。走査除外は正本 walk() と同じ規則
function farm(src, dst) {
  if (!existsSync(src)) return
  if (statSync(src).isDirectory()) {
    mkdirSync(dst, { recursive: true })
    for (const name of readdirSync(src)) {
      if (name === 'node_modules' || name === 'vendor' || name.startsWith('.')) continue
      farm(join(src, name), join(dst, name))
    }
  } else {
    mkdirSync(dirname(dst), { recursive: true })
    symlinkSync(src, dst)
  }
}

const synthRoot = mkdtempSync(join(tmpdir(), 'check-docs-'))
let status = 1
try {
  for (const path of ['AGENTS.md', 'CLAUDE.md', 'DOCS.md', 'DOC-STANDARDS.md', 'docs', 'confidential', 'test-results']) {
    farm(join(productRoot, path), join(synthRoot, path))
  }
  for (const component of ['server', 'drivers']) {
    const paths = component === 'server'
      ? ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md', 'docs', 'examples', 'lanes', 'scripts/design-experiments']
      : ['AGENTS.md', 'CLAUDE.md', 'README.md', 'docs']
    for (const path of paths) {
      farm(join(productRoot, component, path), join(synthRoot, component, path))
    }
  }
  for (const path of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTRIBUTING.md', 'docs', 'plan.md', 'test-results']) {
    farm(join(engineDir, path), join(synthRoot, 'engine', path))
  }
  console.log(`check:docs: worktree検出。engine文書=このツリー、他は ${productRoot} を合成ルートで検査`)
  status = run(join(productRoot, 'scripts/check-docs.mjs'), { ...process.env, DOC_CHECK_ROOT: synthRoot })
} finally {
  rmSync(synthRoot, { recursive: true, force: true })
}
process.exit(status)
