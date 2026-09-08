import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCompositionRoot } from './helpers/compositionRoot'

const read = (path: string): string => readFileSync(resolve(path), 'utf8')

describe('S60 caption surface integration', () => {
  it('caption preload is display-only and cannot reach money/settings/audio effects', () => {
    const preload = read('src/preload/index.ts')
    const surface = preload.slice(preload.indexOf('const captionApi'), preload.indexOf("if (process.argv.includes('--jido-surface=caption'))"))
    expect(surface).toContain('getTranscript')
    expect(surface).toContain('captionOpenMain')
    expect(surface).not.toMatch(/BILLING|COMMERCIAL|SETTINGS|RECORDING|SPEAK_|LISTEN_START|LISTEN_STOP/u)
    expect(surface).not.toContain('ipcRenderer.send(')
    expect(preload).toContain("process.argv.includes('--jido-surface=caption')")
  })

  it('always-on-top rail uses inactive show, all spaces, bounded resize and a dedicated preload', () => {
    const main = readCompositionRoot()
    expect(main).toContain("additionalArguments: ['--jido-surface=caption']")
    expect(main).toContain("window.setAlwaysOnTop(true, 'floating')")
    expect(main).toContain('window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })')
    expect(main).toContain('window.showInactive()')
    expect(main).toContain('minWidth: 320')
    expect(main).toContain('minHeight: 180')
  })

  it('quick caption checks shortcut ownership and shares the exact LISTEN_START command', () => {
    const main = readCompositionRoot()
    expect(main).toContain('if (!globalShortcut.isRegistered(config.hotkeys.quickCaption))')
    expect(main).toContain('globalShortcut.register(')
    expect(main).toContain('config.hotkeys.quickCaption')
    expect(main).toContain('startListenFromUserAction = startListening')
    expect(main).toContain('ipcMain.handle(IPC.R2M.LISTEN_START, startListening)')
    expect(main).toContain('startListenFromUserAction?.()')
  })
})
