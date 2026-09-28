import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { writeNoteUnique } from '../src/main/minutesFile'

describe('writeNoteUnique(退役したInkdown連携由来の重複しない書き出し資産)', () => {
  it('frontmatter付きで書き出し、既存ファイルがあれば連番を振る', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))

    const first = writeNoteUnique(dir, '2026-08-07 会議', '本文1')
    expect(basename(first)).toBe('2026-08-07 会議.md')
    const content = readFileSync(first, 'utf8')
    expect(content).toContain('title: 2026-08-07 会議')
    expect(content).toContain('tags: [議事録]')
    expect(content.endsWith('本文1')).toBe(true)

    const second = writeNoteUnique(dir, '2026-08-07 会議', '本文2')
    expect(basename(second)).toBe('2026-08-07 会議 (2).md')
    const third = writeNoteUnique(dir, '2026-08-07 会議', '本文3')
    expect(basename(third)).toBe('2026-08-07 会議 (3).md')
    expect(readFileSync(first, 'utf8')).toContain('本文1') // 既存を上書きしない
  })

  it('存在しないディレクトリは作成する', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'inkdown-test-')), 'nested', 'deep')
    const file = writeNoteUnique(dir, 'note', 'body')
    expect(readFileSync(file, 'utf8')).toContain('body')
  })

  // S5-1a: 予定の題名「代休（9/23）」で詳細議事録の保存が ENOENT で失敗した(owner 2026-09-28 実地)。
  // 題名の `/` がパスの区切りになり、存在しないフォルダ「…代休（9」へ書こうとしていた
  it('題名に / があっても登録フォルダの直下へ1ファイルで保存する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))
    const file = writeNoteUnique(dir, '2026-09-28 代休（9/23）', '本文')
    expect(dirname(file)).toBe(dir)
    expect(basename(file)).toBe('2026-09-28 代休（9／23）.md')
    expect(readFileSync(file, 'utf8')).toContain('title: 2026-09-28 代休（9/23）')
    expect(readdirSync(dir)).toEqual(['2026-09-28 代休（9／23）.md'])
  })

  it('コロン・制御文字・先頭のドットを名前に残さない', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))
    expect(basename(writeNoteUnique(dir, '..MTG: 予算\u0000\n確認', 'x'))).toBe('MTG： 予算 確認.md')
    expect(basename(writeNoteUnique(dir, '///', 'x'))).toBe('／／／.md')
    expect(basename(writeNoteUnique(dir, '...', 'x'))).toBe('議事録.md')
  })

  it('長い題名は連番を付けてもファイル名の上限(255 バイト)に収める', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))
    const title = `2026-09-28 ${'長い予定の題名'.repeat(30)}`
    const first = writeNoteUnique(dir, title, 'a')
    const second = writeNoteUnique(dir, title, 'b')
    for (const file of [first, second]) expect(Buffer.byteLength(basename(file))).toBeLessThanOrEqual(255)
    expect(basename(second)).toMatch(/ \(2\)\.md$/u)
    expect(readFileSync(first, 'utf8')).toContain(`title: ${title}`)
  })

  it('連番の探索は既存の連番ファイルも飛ばす', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))
    writeFileSync(join(dir, 'x.md'), 'a')
    writeFileSync(join(dir, 'x (2).md'), 'b')
    const file = writeNoteUnique(dir, 'x', 'c')
    expect(basename(file)).toBe('x (3).md')
  })
})
