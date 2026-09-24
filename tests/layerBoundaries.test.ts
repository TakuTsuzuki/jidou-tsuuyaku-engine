import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 層の境界(監査 2026-09-24 L-1/L-2)。shared は main・renderer を import しない(純ロジックの置き場)。
 * main → renderer の import は課金の型の移設(L-1、先送り)で消す予定の3件だけを許し、増えたら落とす。
 */
const root = process.cwd()

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx)$/u.test(name) ? [path] : []
  })
}

const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/gu)].map((match) => match[1])

describe('層の境界', () => {
  it('shared は main・renderer・edition 実装を import しない', () => {
    const violations = sources(join(root, 'src/shared')).flatMap((file) =>
      importsOf(file)
        .filter((spec) => /(^|\/)(main|renderer)(\/|$)|^@edition\//u.test(spec))
        .map((spec) => `${relative(root, file)} -> ${spec}`)
    )
    expect(violations).toEqual([])
  })

  it('main → renderer の import は既知の3件(L-1 先送り)から増えない', () => {
    const files = sources(join(root, 'src/main')).filter((file) =>
      importsOf(file).some((spec) => /(^|\/)renderer(\/|$)|^@edition\/renderer/u.test(spec))
    ).map((file) => relative(root, file)).sort()
    expect(files).toEqual([
      'src/main/commercial/billing/creditRelayBridge.ts',
      'src/main/commercial/billing/purchaseCoordinator.ts',
      'src/main/editionBridge.ts'
    ])
  })
})
