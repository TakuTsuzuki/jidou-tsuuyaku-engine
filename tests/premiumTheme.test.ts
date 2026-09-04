import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../src/renderer/src/style.css'), 'utf8')

describe('S60-5 professional system theme', () => {
  it('OS light/darkへ追従し、reduce motionとincrease contrastを尊重する', () => {
    expect(css).toContain('@media (prefers-color-scheme: light)')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('@media (prefers-contrast: more)')
    expect(css).not.toContain(":root[data-theme='light']")
  })

  it('caption railのsemantic surfaceとfocus ringを持つ', () => {
    expect(css).toContain('.caption-rail')
    expect(css).toContain('.caption-turn-primary')
    expect(css).toContain(':focus-visible')
  })
})
