import { vi, type Mock } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { ContextStore } from '../../src/main/pipeline/context/ContextStore'
import { acquireDeviceOps } from '../../src/main/helperProcesses'
import { SpeakController } from '../../src/main/speak'
import { AudioRouteManager } from '../../src/main/speak/audioRoute'
import { SpeakPlayback, type SpeakPlayerHandlers } from '../../src/main/speak/playback'
import type { SpeakTranscriptDraft } from '../../src/main/speak/transcriptAgent'
import type { SpeakPlaybackPosition } from '../../src/shared/playbackPosition'
import type { ListenOptions } from '../../src/shared/types'
import { fakeContextStore } from './fakeContextStore'
import { createEpochRegistry } from '../../src/main/kernel/epoch'
import { UtteranceScope } from '../../src/main/runtime/UtteranceScope'
import { configureCloudSttAvailability } from '../../src/main/cloudHealth'

/**
 * S33-3: デバイス操作の実行権はプロセスで同時に1系統だけ。テストファイルごとに
 * 一度だけ取得し、コントローラごとに新しいAudioRouteManagerへ渡す(実機の
 * CoreAudioは触らない: 利用側テストはaudioSetupをmock済みで、実行権のon/offは
 * そのmockへ遅延委譲される)。SpeakControllerを省略引数で作ると実行権の二重取得で
 * 落ちるため、ここで注入する
 */
const deviceOps = acquireDeviceOps('audio-route')

/** S33-4b: ネイティブ再生プレイヤーのフェイク(audio-playプロセスは起動しない) */
export interface FakePlaybackPlayer {
  session: 'speak-tts' | 'speak-stream'
  inputRate: number
  handlers: SpeakPlayerHandlers
  device: string | null
  written: Buffer[]
  ended: boolean
  aborted: boolean
  running: boolean
  start(device: string): void
  write(frame: ArrayBuffer | Buffer): boolean
  end(): void
  abort(): void
  isRunning(): boolean
}

export interface SpeakControllerHarness {
  controller: SpeakController
  onMessage: Mock
  /** win.webContents.send のスパイ(IPCチャンネル・payloadの検証用) */
  send: Mock
  onTranscript: Mock<(draft: SpeakTranscriptDraft) => void>
  onSpoken: Mock
  /** S33-4b: 生成されたネイティブ再生プレイヤー(音声送出の検証用) */
  playbackPlayers: FakePlaybackPlayer[]
  /** S33-4b: rendererへ送られる再生位置イベント(SPEAK_PLAYBACK_POSITION) */
  playbackPositions: SpeakPlaybackPosition[]
}

const live: SpeakController[] = []

/**
 * SpeakControllerの生成ボイラープレート(旧5箇所コピペ)の一本化。
 * afterEachで cleanupSpeakControllers() を呼びタイマー等を確実に破棄する。
 * S33-4b: ネイティブ再生は実SpeakPlayback+フェイクプレイヤーで注入する
 * (排水完了→idle・barge-in停止の意味論を実装ごと検証するため)
 */
export function makeSpeakController(
  opts: {
    store?: ContextStore
    win?: boolean
    langs?: ListenOptions
    admitUtterance?: (id: string) => UtteranceScope | null
    relay?: ConstructorParameters<typeof SpeakController>[10]
    /** Fresh provider/admission proof supplied by the main SSoT in production. */
    cloudSttAvailable?: boolean
  } = {}
): SpeakControllerHarness {
  // Unit tests that exercise a successful direct/BYOK live session must model
  // an affirmative provider proof. Production no longer treats an unprobed
  // credential as available.
  configureCloudSttAvailability(
    () => opts.cloudSttAvailable ?? Boolean(process.env.OPENAI_API_KEY)
  )
  const onMessage = vi.fn()
  const onSpoken = vi.fn()
  const onTranscript = vi.fn<(draft: SpeakTranscriptDraft) => void>()
  const send = vi.fn()
  const win =
    opts.win === false ? null : ({ webContents: { send } } as unknown as BrowserWindow)
  const playbackPlayers: FakePlaybackPlayer[] = []
  const playbackPositions: SpeakPlaybackPosition[] = []
  let controller: SpeakController
  const playback = new SpeakPlayback({
    createPlayer: (session, options, handlers) => {
      const player: FakePlaybackPlayer = {
        session,
        inputRate: options.inputRate,
        handlers,
        device: null,
        written: [],
        ended: false,
        aborted: false,
        running: false,
        start(device: string) {
          this.device = device
          this.running = true
        },
        write(frame: ArrayBuffer | Buffer) {
          if (!this.running || this.ended) return { kind: 'closed' as const }
          this.written.push(Buffer.isBuffer(frame) ? Buffer.from(frame) : Buffer.from(frame))
          return { kind: 'admitted' as const, backpressured: false }
        },
        end() {
          this.ended = true
        },
        abort() {
          this.aborted = true
          this.running = false
        },
        isRunning() {
          return this.running
        }
      }
      playbackPlayers.push(player)
      return player
    },
    deviceStatus: async () => ({
      devices: [
        { name: 'Built-in Mic', inputs: 1, outputs: 0 },
        { name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
      ],
      defaultInput: 'mic'
    }),
    virtualMicCandidates: ['NinjaMic 16ch', 'BlackHole 16ch'],
    onPosition: (position) => playbackPositions.push(position),
    // 本体(speak.ts既定生成)と同じ配線: 排水完了がspeaking→idleを駆動する(R10)
    onStreamDrained: () => controller.onPlaybackDone(),
    onTtsDone: () => controller.onPlaybackDone(),
    onTerminalFact: (fact) => controller.onPlaybackTerminal(fact),
    onMessage: (message) => onMessage(message)
  })
  controller = new SpeakController(
    () => win,
    () => opts.langs ?? ({ myLang: 'ja', meetingLang: 'en' }),
    opts.store ?? fakeContextStore(),
    undefined,
    onSpoken,
    onMessage,
    undefined,
    onTranscript,
    new AudioRouteManager(deviceOps),
    playback,
    opts.relay
  )
  // Production uses MeetingRuntimeCoordinator for this callback. The harness
  // supplies the same real EpochRegistry/UtteranceScope mechanism without
  // introducing an application lifecycle into every Speak unit test.
  if (opts.admitUtterance) {
    controller.admitConsecutiveUtterance = opts.admitUtterance
  } else {
    const epochs = createEpochRegistry()
    const meeting = epochs.openExpected({ kind: 'meeting', resourceId: 'speak-harness' }, null)
    if (!meeting.ok) throw new Error('speak harness meeting admission failed')
    let expectedUtteranceEpoch: number | null = null
    controller.admitConsecutiveUtterance = (id) => {
      const opened = UtteranceScope.create(epochs, meeting.token, id, expectedUtteranceEpoch)
      if (!opened.ok) return null
      expectedUtteranceEpoch = opened.scope.token.epoch
      return opened.scope
    }
  }
  live.push(controller)
  return { controller, onMessage, onSpoken, send, onTranscript, playbackPlayers, playbackPositions }
}

export function cleanupSpeakControllers(): void {
  for (const controller of live.splice(0)) controller.cancel()
  configureCloudSttAvailability(null)
}
