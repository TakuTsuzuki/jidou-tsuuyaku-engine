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
    expect(main).toContain('window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })')
    // AP-88: every overlay must skip the process-type transform, or the app leaves the Dock/Cmd+Tab.
    expect(main.match(/setVisibleOnAllWorkspaces\(true, \{ visibleOnFullScreen: true, skipTransformProcessType: true \}\)/g)).toHaveLength(3)
    expect(main).not.toMatch(/setVisibleOnAllWorkspaces\(true, \{ visibleOnFullScreen: true \}\)/)
    expect(main).toContain('window.showInactive()')
    expect(main).toContain('minWidth: 320')
    expect(main).toContain('minHeight: 180')
  })

  it('caption toggle cannot start capture; meeting and speech use the common shortcut owner', () => {
    const main = readCompositionRoot()
    const captionAction = main.slice(main.indexOf('function runQuickCaption('), main.indexOf('let hotkeyClaimResult'))
    expect(captionAction).not.toMatch(/startListen|startRecording|register/u)
    expect(captionAction).toContain('hideCaptionWindow()')
    expect(captionAction).toContain('showCaptionWindow(screenShareProtection)')
    expect(main).toContain('new ShortcutController(')
    expect(main).toContain('meetingShortcut = new MeetingShortcutToggle(')
    expect(main).toContain('meetingRuntime.hasPendingCleanup(), startListening, stopListening')
    expect(main).not.toContain('globalShortcut.register(')
  })
})
