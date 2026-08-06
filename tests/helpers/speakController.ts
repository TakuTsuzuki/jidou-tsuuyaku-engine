import { vi, type Mock } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { ContextStore } from '../../src/main/pipeline/context/ContextStore'
import { SpeakController } from '../../src/main/speak'
import { fakeContextStore } from './fakeContextStore'

export interface SpeakControllerHarness {
  controller: SpeakController
  onMessage: Mock
  /** win.webContents.send のスパイ(IPCチャンネル・payloadの検証用) */
  send: Mock
}

const live: SpeakController[] = []

/**
 * SpeakControllerの生成ボイラープレート(旧5箇所コピペ)の一本化。
 * afterEachで cleanupSpeakControllers() を呼びタイマー等を確実に破棄する。
 */
export function makeSpeakController(
  opts: { store?: ContextStore; win?: boolean } = {}
): SpeakControllerHarness {
  const onMessage = vi.fn()
  const send = vi.fn()
  const win =
    opts.win === false ? null : ({ webContents: { send } } as unknown as BrowserWindow)
  const controller = new SpeakController(
    () => win,
    () => ({ myLang: 'ja', meetingLang: 'en' }),
    opts.store ?? fakeContextStore(),
    undefined,
    undefined,
    onMessage
  )
  live.push(controller)
  return { controller, onMessage, send }
}

export function cleanupSpeakControllers(): void {
  for (const controller of live.splice(0)) controller.cancel()
}
