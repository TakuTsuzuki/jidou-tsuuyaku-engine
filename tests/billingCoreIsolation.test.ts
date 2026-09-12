import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * S68: `src/shared/billing/*.ts` is the reference implementation of the kakigori pricing-pattern
 * toolkit (server R-48). It must stay extractable to `@kakigori/billing-core`: no imports from
 * engine-specific modules (other @shared modules, main, renderer, electron, node built-ins).
 */
const dir = resolve(__dirname, '../src/shared/billing')

describe('S68 billing純関数はengine依存ゼロ(ツールキット参照実装の縫い目)', () => {
  it('src/shared/billing/*.ts は同ディレクトリ内の相対importしか持たない', () => {
    const files = readdirSync(dir).filter((name) => name.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const source = readFileSync(resolve(dir, file), 'utf8')
      const specifiers = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gmu)].map((match) => match[1]!)
      const foreign = specifiers.filter((specifier) => !/^\.\/[A-Za-z0-9_-]+$/u.test(specifier))
      expect(foreign, `${file} imports`).toEqual([])
    }
  })
})
