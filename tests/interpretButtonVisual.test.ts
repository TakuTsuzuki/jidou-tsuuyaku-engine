import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(process.cwd(), 'src/renderer/src/style.css'), 'utf8')

describe('InterpretButton semantic contrast', () => {
  it('uses the shared primary palette for the idle action and badge', () => {
    expect(css).toMatch(/\.interpret-btn\s*\{[^}]*background:\s*var\(--primary\)[^}]*color:\s*#fff/su)
    expect(css).toMatch(/\.interpret-btn:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--primary-hover\)/su)
    expect(css).toMatch(/\.interpret-btn-badge\s*\{[^}]*color:\s*#fff[^}]*background:\s*var\(--primary-active\)/su)
  })
})
