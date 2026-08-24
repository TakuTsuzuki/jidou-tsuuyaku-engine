import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

type SpecRow = {
  id: string
  baseId: string
  testColumn: string
  classification: 'concrete' | 'e2e' | 'weak'
}

type WeakTestColumnAllowance = {
  id: string
  reason: string
}

const root = process.cwd()
const specsPath = join(root, 'docs/SPECS.md')
const allowancesPath = join(root, 'tests/fixtures/specsWeakTestColumn.json')
const testsRoot = join(root, 'tests')

function splitMarkdownRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
}

function parseSpecRows(markdown: string): SpecRow[] {
  const rows: SpecRow[] = []
  for (const line of markdown.split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) continue
    const cells = splitMarkdownRow(line)
    const idMatch = cells[0]?.match(/^(S\d+-\d+\S*)/)
    if (!idMatch || cells.length < 2) continue

    const id = idMatch[1]
    const baseId = id.match(/^S\d+-\d+/)?.[0]
    if (!baseId) continue
    const testColumn = cells.at(-1) ?? ''
    const classification = /`[^`\n]*\.test\.ts`/.test(testColumn)
      ? 'concrete'
      : /(?:V\d+|test:e2e|E2E)/i.test(testColumn)
        ? 'e2e'
        : 'weak'
    rows.push({ id, baseId, testColumn, classification })
  }
  return rows
}

function readAllowances(): WeakTestColumnAllowance[] {
  const parsed: unknown = JSON.parse(readFileSync(allowancesPath, 'utf8'))
  if (!Array.isArray(parsed)) throw new TypeError('weak test-column allowance list must be an array')
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new TypeError(`allowance[${index}] must be an object`)
    }
    const { id, reason } = entry as Record<string, unknown>
    if (typeof id !== 'string' || typeof reason !== 'string') {
      throw new TypeError(`allowance[${index}] must have string id and reason`)
    }
    return { id, reason }
  })
}

function testFilesUnder(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...testFilesUnder(path))
    else if (/\.test\.tsx?$/.test(entry.name)) files.push(path)
  }
  return files
}

function describeSpecIds(source: string): string[] {
  const ids: string[] = []
  const staticDescribe = /\bdescribe(?:\.\w+)?\s*\(\s*(['"`])([^'"`\n]*)\1/g
  for (const describeMatch of source.matchAll(staticDescribe)) {
    for (const idMatch of describeMatch[2].matchAll(/S\d+-\d+/g)) ids.push(idMatch[0])
  }
  return ids
}

function referencedTestFiles(rows: SpecRow[]): string[] {
  const references = new Set<string>()
  for (const row of rows) {
    for (const match of row.testColumn.matchAll(/`([^`\n]*\.test\.tsx?)`/g)) {
      references.add(match[1])
    }
  }
  return [...references]
}

describe('T112 SPECS test-column integrity', () => {
  const rows = parseSpecRows(readFileSync(specsPath, 'utf8'))

  it('requires every weak row to have one concrete, non-placeholder allowance reason', () => {
    const weakIds = rows.filter((row) => row.classification === 'weak').map((row) => row.id).sort()
    const allowances = readAllowances()
    const allowanceIds = allowances.map((entry) => entry.id).sort()

    expect(new Set(allowanceIds).size, 'allowance IDs must be unique').toBe(allowanceIds.length)
    for (const { id, reason } of allowances) {
      expect(reason.trim(), `${id} must have a reason`).not.toBe('')
      expect(reason.trim(), `${id} must not have a placeholder reason`).not.toMatch(
        /^(?:(?:TODO|TBD|未定|後で|要検討|なし)(?:$|[:：\s])|-+$)/i
      )
    }
    expect(allowanceIds, 'weak rows and allowances must match exactly').toEqual(weakIds)
  })

  it('requires every specification ID in a describe string to exist in SPECS', () => {
    const specIds = new Set(rows.map((row) => row.baseId))
    const missing = testFilesUnder(testsRoot).flatMap((file) =>
      describeSpecIds(readFileSync(file, 'utf8'))
        .filter((id) => !specIds.has(id))
        .map((id) => `${relative(root, file)}: ${id}`)
    )
    expect(missing).toEqual([])
  })

  it('requires every test file referenced by a SPECS test column to exist under tests/', () => {
    const missing = referencedTestFiles(rows).filter((reference) => {
      const candidate = reference.startsWith('tests/')
        ? resolve(root, reference)
        : resolve(testsRoot, reference)
      const insideTests = relative(testsRoot, candidate)
      return insideTests.startsWith('..') || basename(candidate) === '' ||
        !existsSync(candidate) || !statSync(candidate).isFile()
    })
    expect(missing).toEqual([])
  })
})
