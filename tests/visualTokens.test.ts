import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(process.cwd(), 'src/renderer/src/style.css'), 'utf8')
const settingsModal = readFileSync(join(process.cwd(), 'src/renderer/src/components/SettingsModal.tsx'), 'utf8')
const requiredTokens = [
  'canvas', 'surface', 'subtle', 'text', 'muted', 'border',
  'primary', 'primary-hover', 'primary-active', 'success', 'warning',
  'danger', 'info', 'focus', 'backdrop'
] as const

function variables(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/gu)].map((match) => [match[1], match[2].trim()]))
}

function hexToLuminance(value: string): number {
  const channels = value.match(/[\da-f]{2}/giu)?.map((channel) => Number.parseInt(channel, 16) / 255)
  if (!channels || channels.length !== 3) throw new Error(`expected #rrggbb, got ${value}`)
  const [red, green, blue] = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function contrast(left: string, right: string): number {
  const a = hexToLuminance(left)
  const b = hexToLuminance(right)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function themeBlocks(): Array<{ name: string; tokens: Record<string, string> }> {
  const dark = css.match(/^:root\s*\{([\s\S]*?)\n\}/u)?.[1]
  const light = css.match(/@media \(prefers-color-scheme: light\)\s*\{\s*:root\s*\{([\s\S]*?)\n  \}\n\}/u)?.[1]
  if (!dark || !light) throw new Error('light and dark theme roots are required')
  return [{ name: 'dark', tokens: variables(dark) }, { name: 'light', tokens: variables(light) }]
}

describe('semantic visual tokens', () => {
  it('follows the system appearance without a duplicate in-product theme toggle', () => {
    expect(css).toMatch(/prefers-color-scheme:\s*light/u)
    expect(css).not.toMatch(/:root\[data-theme=['"]light['"]\]/u)
  })

  it('defines one complete semantic palette for light and dark', () => {
    for (const { name, tokens } of themeBlocks()) {
      for (const token of requiredTokens) expect(tokens[token], `${name} --${token}`).toBeTruthy()
    }
  })

  it('keeps normal text and every interactive label at WCAG AA contrast', () => {
    for (const { name, tokens } of themeBlocks()) {
      for (const foreground of ['text', 'muted'] as const) {
        for (const background of ['canvas', 'surface', 'subtle'] as const) {
          expect(contrast(tokens[foreground], tokens[background]), `${name} ${foreground}/${background}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      for (const background of ['primary', 'primary-hover', 'primary-active'] as const) {
        expect(contrast('#ffffff', tokens[background]), `${name} CTA text/${background}`).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrast(tokens.muted, tokens.subtle), `${name} disabled label`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps controls, focus, and status foregrounds distinguishable without color alone', () => {
    for (const { name, tokens } of themeBlocks()) {
      for (const foreground of ['border', 'primary', 'focus'] as const) {
        expect(contrast(tokens[foreground], tokens.surface), `${name} ${foreground}/surface`).toBeGreaterThanOrEqual(3)
      }
      for (const foreground of ['success', 'warning', 'danger', 'info'] as const) {
        expect(contrast(tokens[foreground], tokens.surface), `${name} ${foreground}/surface`).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(css).toMatch(/\.badge\.ok\s*\{[^}]*color:\s*var\(--success\)[^}]*border-color:/su)
    expect(css).toMatch(/\.badge\.off[^}]*color:\s*var\(--warning\)[^}]*border-color:/su)
    expect(css).toMatch(/\.badge\.cloud[^}]*color:\s*var\(--info\)[^}]*border-color:/su)
    expect(css).toMatch(/\.listen-toggle\.on\s*\{[^}]*background:\s*var\(--danger\)/su)
  })
})

describe('billing and narrow-window visual contract', () => {
  it('uses card hierarchy, readable copy, and complete CTA states', () => {
    expect(css).toMatch(/\[data-billing-section\]\s*\{[^}]*border:\s*1px solid var\(--border-subtle\)[^}]*border-radius:/su)
    expect(css).toMatch(/\[data-billing-section\]\s+(?:p|p,)[\s\S]*?line-height:\s*1\.[6-9]/u)
    expect(css).toMatch(/data-billing-section='legal'[\s\S]*?list-style:\s*none/u)
    expect(css).toMatch(/data-billing-section='legal'[\s\S]*?white-space:\s*normal/u)
    expect(css).toMatch(/data-billing-section='legal'[\s\S]*?overflow-wrap:\s*anywhere/u)
    expect(css).toMatch(/data-billing-section='price'[\s\S]*?billing-primary-action:hover/u)
    expect(css).toMatch(/data-billing-section='price'[\s\S]*?billing-primary-action:active/u)
    expect(css).toMatch(/data-billing-section='price'[\s\S]*?billing-primary-action:disabled/u)
  })

  it('prevents vertical header labels and two-axis settings overflow', () => {
    expect(css).toMatch(/language-header-field\s*>\s*span[\s\S]*?white-space:\s*nowrap/u)
    expect(css).toMatch(/language-header-field\s*>\s*span[\s\S]*?text-overflow:\s*ellipsis/u)
    expect(css).toMatch(/language-header-field\s+select[\s\S]*?min-height:\s*(?:36px|[4-9]\dpx)/u)
    expect(css).toMatch(/\.modal\s*\{[^}]*display:\s*flex[^}]*overflow:\s*hidden/su)
    expect(css).toMatch(/\.modal-scroll-content\s*\{[^}]*min-height:\s*0[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto/su)
    expect(css).toMatch(/\.settings-modal-footer\s*\{[^}]*flex:\s*0 0 auto/su)
  })

  it('separates stable settings categories instead of one long operational list', () => {
    for (const section of ['general', 'language', 'meeting', 'audio', 'privacy', 'account']) {
      expect(settingsModal).toContain(`activeSection === '${section}'`)
      expect(settingsModal).toContain(`settings-panel-${section}`)
    }
    expect(settingsModal).toContain('<SettingsLanguageEditor showHeading={false} />')
    expect(settingsModal).not.toContain('クラウド(正式版・推奨)')
    expect(settingsModal).not.toContain('ローカル(ベータ)')
  })

  it('keeps visible focus and honors reduced motion for the full billing surface', () => {
    expect(css).toMatch(/:focus-visible[\s\S]*?outline:\s*3px solid var\(--focus\)/u)
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*?data-billing-shared-root/u)
  })

  it('strengthens control boundaries and focus when the OS requests more contrast', () => {
    expect(css).toMatch(/@media \(prefers-contrast:\s*more\)[\s\S]*?--control-border:\s*#f8fafc/u)
    expect(css).toMatch(/prefers-contrast:\s*more\) and \(prefers-color-scheme:\s*light\)[\s\S]*?--control-border:\s*#202326/u)
    expect(css).toMatch(/@media \(prefers-contrast:\s*more\)[\s\S]*?:focus-visible[\s\S]*?outline-width:\s*4px/u)
    expect(css).toMatch(/@media \(prefers-contrast:\s*more\)[\s\S]*?button[\s\S]*?border-color:\s*var\(--control-border\)/u)
  })
})
