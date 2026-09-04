import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  template: [] as Electron.MenuItemConstructorOptions[],
  contextMenu: null as null | ((event: unknown, params: {
    isEditable: boolean
    selectionText: string
    editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
  }) => void)
}))
vi.mock('electron', () => ({
  clipboard: { writeText: vi.fn() },
  Menu: {
    buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => {
      electron.template = template
      return { popup: vi.fn() }
    }
  }
}))

import { attachTextContextMenu, showHeaderMenu, showPaneMenu } from '../src/main/headerMenu'

const state = {
  hasTranscript: false,
  exporting: false,
  listening: false,
  recording: false,
  live: false,
  liveAvailable: false,
  liveRequiresBoost: false
}

describe('S60 subtractive native header menu', () => {
  beforeEach(() => {
    electron.template = []
    electron.contextMenu = null
  })

  it('字幕は常時入口、録音と同時通訳はセッション条件でfail closed', async () => {
    const result = showHeaderMenu(null, state)
    const caption = electron.template.find((item) => item.label === '字幕ウィンドウを表示')
    const recording = electron.template.find((item) => item.label === '会議音声を保存…')
    const live = electron.template.find((item) => item.label === '同時通訳を開始')
    expect(caption?.accelerator).toBe('Control+Alt+Space')
    expect(recording?.enabled).toBe(false)
    expect(live?.enabled).toBe(false)
    ;(caption?.click as (() => void) | undefined)?.()
    await expect(result).resolves.toEqual({ action: 'show-caption' })
  })

  it('active stateだけをchecked表示し、停止操作は常に残す', async () => {
    const result = showHeaderMenu(null, {
      ...state,
      listening: true,
      recording: true,
      live: true
    })
    const recording = electron.template.find((item) => item.label === '会議音声の保存を停止')
    const live = electron.template.find((item) => item.label === '同時通訳を停止')
    expect(recording).toMatchObject({ checked: true, enabled: true })
    expect(live).toMatchObject({ checked: true, enabled: true })
    ;(live?.click as (() => void) | undefined)?.()
    await expect(result).resolves.toEqual({ action: 'toggle-live' })
  })

  it('端末内で会議中なら同時通訳をdisabledにせずブースト意図として返す', async () => {
    const result = showHeaderMenu(null, {
      ...state,
      listening: true,
      liveRequiresBoost: true
    })
    const live = electron.template.find((item) => item.label === 'ブーストして同時通訳を開始…')
    expect(live?.enabled).toBe(true)
    ;(live?.click as (() => void) | undefined)?.()
    await expect(result).resolves.toEqual({ action: 'toggle-live' })
  })

  it('英語UIではネイティブメニューも英語にする', () => {
    void showHeaderMenu(null, { ...state, uiLanguage: 'en' })
    expect(electron.template.map((item) => item.label).filter(Boolean)).toEqual([
      'Show captions window',
      'Save meeting audio…',
      'Start simultaneous interpretation',
      'Start a new meeting (clear transcript and minutes)…',
      'Generate detailed minutes…'
    ])

    void showPaneMenu(null, {
      pane: 'transcript',
      segment: { original: 'hello', full: 'hello\nこんにちは' },
      hasContent: true,
      canExport: true,
      exporting: false,
      uiLanguage: 'en'
    })
    expect(electron.template.map((item) => item.label).filter(Boolean)).toEqual([
      'Copy original',
      'Copy original + translation',
      'Copy entire transcript',
      'Generate detailed minutes…',
      'Start a new meeting (clear transcript and minutes)…',
      'Settings…'
    ])

    attachTextContextMenu({
      webContents: {
        on: (_channel: string, handler: typeof electron.contextMenu) => { electron.contextMenu = handler }
      }
    } as never, () => 'en')
    electron.contextMenu?.({}, {
      isEditable: true,
      selectionText: '',
      editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
    })
    expect(electron.template.map((item) => item.label).filter(Boolean)).toEqual([
      'Cut', 'Copy', 'Paste', 'Select All'
    ])
  })
})
