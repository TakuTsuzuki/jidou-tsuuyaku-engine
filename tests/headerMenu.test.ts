import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  template: [] as Electron.MenuItemConstructorOptions[]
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

import { showHeaderMenu } from '../src/main/headerMenu'

const state = {
  hasTranscript: false,
  exporting: false,
  listening: false,
  recording: false,
  live: false,
  liveAvailable: false
}

describe('S60 subtractive native header menu', () => {
  beforeEach(() => {
    electron.template = []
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
})
