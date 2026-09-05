import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { mergeSettingsPatch } from '../src/main/settings'
import { readCompositionRoot } from './helpers/compositionRoot'

const root = process.cwd()
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('Language Settings V2 Phase 5 production surface', () => {
  it('does not let legacy settings patches write myLang or meetingLang', () => {
    const next = mergeSettingsPatch(
      DEFAULT_SETTINGS,
      { myLang: 'ko', meetingLang: 'zh' } as never
    )
    expect(next).not.toHaveProperty('myLang')
    expect(next).not.toHaveProperty('meetingLang')
  })

  it('has no renderer LISTEN_SET_LANGS call or legacy language settings write', () => {
    const renderer = [
      'src/renderer/src/App.tsx',
      'src/renderer/src/components/HeaderBar.tsx',
      'src/renderer/src/components/SettingsModal.tsx'
    ].map(read).join('\n')
    expect(renderer).not.toMatch(/\.setListenLangs\s*\(/u)
    expect(renderer).not.toMatch(/persistSetting\s*\(\s*\{\s*(?:myLang|meetingLang)/u)
    expect(renderer).not.toMatch(/saveSettings\s*\(\s*\{[^}]*\b(?:myLang|meetingLang)\b/su)
  })

  it('keeps one V2 provider owner for both existing Header controls and Settings', () => {
    const headerBar = read('src/renderer/src/components/HeaderBar.tsx')
    const header = read('src/renderer/src/components/language/HeaderLanguageControls.tsx')
    const settings = read('src/renderer/src/components/language/SettingsLanguageEditor.tsx')
    expect(headerBar).toContain('<HeaderLanguageControls')
    expect(header).toContain('useLanguagePreferences()')
    expect(settings).toContain('useLanguagePreferences()')
    expect(header).not.toContain('useLanguage()')
    expect(settings).not.toContain('useLanguage()')
  })

  it('removes every wizard/search/filter/matrix owner from production routes', () => {
    const production = [
      'src/renderer/src/main.tsx',
      'src/renderer/src/App.tsx',
      'src/renderer/src/components/HeaderBar.tsx',
      'src/renderer/src/components/SettingsModal.tsx',
      'src/renderer/src/components/language/HeaderLanguageControls.tsx',
      'src/renderer/src/components/language/SettingsLanguageEditor.tsx'
    ].map(read).join('\n')
    for (const forbidden of [
      'LanguageSetupRoute',
      'SettingsLanguageSection',
      'CapabilityMatrix',
      'searchLanguages',
      'region filter',
      'enabledLanguages'
    ]) expect(production).not.toContain(forbidden)
  })

  it('keeps language controls persistent while moving simultaneous mode out of the header', () => {
    const headerBar = read('src/renderer/src/components/HeaderBar.tsx')
    const menuOwner = read('src/main/headerMenu.ts')
    expect(headerBar).toContain('<HeaderLanguageControls')
    expect(headerBar).not.toContain('className={`live-switch')
    expect(menuOwner).toContain("click: () => done({ action: 'toggle-live' })")
  })

  it('removes needs_setup from close and quit gates', () => {
    const main = readCompositionRoot()
    for (const block of main.match(/(?:before-quit|close)[\s\S]{0,1800}/gu) ?? []) {
      expect(block).not.toContain('needs_setup')
    }
  })
})

describe('Language Settings V2 Phase 8 renderer cleanup', () => {
  it('has no production import, route, IPC, or CSS reachability for legacy language setup', () => {
    const runtime = [
      'src/renderer/src/main.tsx',
      'src/renderer/src/App.tsx',
      'src/renderer/src/components/HeaderBar.tsx',
      'src/renderer/src/components/SettingsModal.tsx',
      'src/shared/ipc.ts'
    ].map(read).join('\n')
    expect(runtime).not.toMatch(
      /\bLanguage(?:SetupRoute|HydrationRoute|Provider|SetupDraftCoordinator)\b|SettingsLanguageSection|CapabilityMatrix|LANGUAGE_(?:SNAPSHOT|CATALOG|COMMAND|SETUP|CLOSE|QUIT)/u
    )
    const css = read('src/renderer/src/style.css')
    expect(css).not.toMatch(/language-(?:setup|step|progress|option|choice)|capability-matrix|data-language-shared-root='hydration'/u)
  })

  it('has one V2 preferences provider and no legacy renderer mode/profile path', () => {
    const main = read('src/renderer/src/main.tsx')
    const app = read('src/renderer/src/App.tsx')
    expect(main).toContain('<LanguagePreferencesProvider>')
    expect(main).not.toContain('<LanguageProvider>')
    expect(app).not.toMatch(/useOptionalLanguage|runtimeLanguage|preferredMode/u)
    expect(app).toContain('billingModeForSpeakPhase(speakState.phase)')
  })
})
