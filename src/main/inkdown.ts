import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { InkdownStatus } from '@shared/types'

/**
 * 議事録ノートの書き出し。
 * 既定は登録フォルダ(UserSettings.minutesFolder)への保存。
 * アプリ連携(inkdownIntegration)ON時のみ、InkdownのVaultへ保存してInkdownで開く。
 * frontmatter(title/created/updated/tags: [議事録])はObsidian互換の汎用形式なので両モード共通。
 */

const INKDOWN_SETTINGS = join(homedir(), 'Library/Application Support/inkdown/settings.json')
const INKDOWN_APP = '/Applications/Inkdown.app'
const VAULT_SUBFOLDER = '議事録'

export function inkdownStatus(): InkdownStatus {
  const available = existsSync(INKDOWN_APP) || existsSync(INKDOWN_SETTINGS)
  return { available, vaultPath: available ? resolveVaultPath() : null }
}

function resolveVaultPath(): string {
  try {
    const settings = JSON.parse(readFileSync(INKDOWN_SETTINGS, 'utf8')) as { vaultPath?: string }
    if (settings.vaultPath) return settings.vaultPath
  } catch {
    // 設定が読めなければInkdownの既定Vaultへフォールバック
  }
  return join(homedir(), 'Documents', 'InkdownVault')
}

/** frontmatter付きノートを重複しないファイル名でdirへ書き出す */
export function writeNoteUnique(dir: string, titleBase: string, body: string): string {
  mkdirSync(dir, { recursive: true })
  let file = join(dir, `${titleBase}.md`)
  for (let i = 2; existsSync(file); i++) file = join(dir, `${titleBase} (${i}).md`)

  const now = new Date().toISOString()
  const md = [
    '---',
    `title: ${titleBase}`,
    `created: ${now}`,
    `updated: ${now}`,
    'tags: [議事録]',
    '---',
    '',
    body
  ].join('\n')
  writeFileSync(file, md, 'utf8')
  return file
}

/** 登録フォルダへ保存し、Finderで表示 */
export function saveMinutesToFolder(dir: string, titleBase: string, body: string): string {
  const file = writeNoteUnique(dir, titleBase, body)
  execFile('open', ['-R', file])
  return file
}

/** Inkdown連携: Vaultの議事録サブフォルダへ保存し、Inkdownで開く */
export function saveMinutesToInkdown(titleBase: string, body: string): string {
  const file = writeNoteUnique(join(resolveVaultPath(), VAULT_SUBFOLDER), titleBase, body)
  execFile('open', ['-a', 'Inkdown', file], (err) => {
    if (err) execFile('open', ['-R', file]) // Inkdownが開けなければFinderで表示
  })
  return file
}
