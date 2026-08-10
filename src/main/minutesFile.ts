import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 議事録ノートの書き出し(S5-1 v2: 登録フォルダ保存のみ)。
 * Inkdown連携は商用版で廃止(DESIGN-UI-COCKPIT-V2 §9.4、2026-08-10 ユーザー判断)。
 * frontmatter(title/created/updated/tags: [議事録])はObsidian互換の汎用形式。
 */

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
