import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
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

  it('連番の探索は既存の連番ファイルも飛ばす', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdown-test-'))
    writeFileSync(join(dir, 'x.md'), 'a')
    writeFileSync(join(dir, 'x (2).md'), 'b')
    const file = writeNoteUnique(dir, 'x', 'c')
    expect(basename(file)).toBe('x (3).md')
  })
})
