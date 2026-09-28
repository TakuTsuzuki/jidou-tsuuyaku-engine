import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 議事録ノートの書き出し(S5-1 v2: 登録フォルダ保存のみ)。
 * Inkdown連携は商用版で廃止(DESIGN-UI-COCKPIT-V2 §9.4、2026-08-10 ユーザー判断)。
 * frontmatter(title/created/updated/tags: [議事録])はObsidian互換の汎用形式。
 */

/** 連番「 (9999)」と拡張子を足してもファイル名の上限(APFS 255 バイト)に収まる幹の長さ */
const STEM_MAX_BYTES = 240

/**
 * S5-1a: 題名(予定名・会議名)をファイル名の幹にする。題名は利用者や予定が決めるので、
 * パスの区切り `/`・Finder で `/` に見える `:`・制御文字・先頭のドット(隠しファイル)をそのまま使わない
 * (owner 2026-09-28: 予定名「代休（9/23）」で保存が ENOENT になった)。
 */
export function noteFileStem(titleBase: string): string {
  const cleaned = titleBase
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\//gu, '／')
    .replace(/:/gu, '：')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
    .trim()
  let stem = ''
  for (const char of cleaned) {
    if (Buffer.byteLength(stem + char) > STEM_MAX_BYTES) break
    stem += char
  }
  return stem.trim() || '議事録'
}

/** frontmatter付きノートを重複しないファイル名でdirへ書き出す */
export function writeNoteUnique(dir: string, titleBase: string, body: string): string {
  mkdirSync(dir, { recursive: true })
  const stem = noteFileStem(titleBase)
  let file = join(dir, `${stem}.md`)
  for (let i = 2; existsSync(file); i++) file = join(dir, `${stem} (${i}).md`)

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
