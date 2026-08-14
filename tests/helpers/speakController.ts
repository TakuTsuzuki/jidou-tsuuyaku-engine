import { vi, type Mock } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { ContextStore } from '../../src/main/pipeline/context/ContextStore'
import { acquireDeviceOps } from '../../src/main/helperProcesses'
import { SpeakController } from '../../src/main/speak'
import { AudioRouteManager } from '../../src/main/speak/audioRoute'
import type { SpeakTranscriptDraft } from '../../src/main/speak/transcriptAgent'
import { fakeContextStore } from './fakeContextStore'

/**
 * S33-3: デバイス操作の実行権はプロセスで同時に1系統だけ。テストファイルごとに
 * 一度だけ取得し、コントローラごとに新しいAudioRouteManagerへ渡す(実機の
 * CoreAudioは触らない: 利用側テストはaudioSetupをmock済みで、実行権のon/offは
 * そのmockへ遅延委譲される)。SpeakControllerを省略引数で作ると実行権の二重取得で
 * 落ちるため、ここで注入する
 */
const deviceOps = acquireDeviceOps('audio-route')

export interface SpeakControllerHarness {
  controller: SpeakController
  onMessage: Mock
  /** win.webContents.send のスパイ(IPCチャンネル・payloadの検証用) */
  send: Mock
  onTranscript: Mock<(draft: SpeakTranscriptDraft) => void>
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
  const onTranscript = vi.fn<(draft: SpeakTranscriptDraft) => void>()
  const send = vi.fn()
  const win =
    opts.win === false ? null : ({ webContents: { send } } as unknown as BrowserWindow)
  const controller = new SpeakController(
    () => win,
    () => ({ myLang: 'ja', meetingLang: 'en' }),
    opts.store ?? fakeContextStore(),
    undefined,
    undefined,
    onMessage,
    undefined,
    onTranscript,
    new AudioRouteManager(deviceOps)
  )
  live.push(controller)
  return { controller, onMessage, send, onTranscript }
}

export function cleanupSpeakControllers(): void {
  for (const controller of live.splice(0)) controller.cancel()
}
