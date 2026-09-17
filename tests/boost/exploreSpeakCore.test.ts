/**
 * コア機能の背骨(音声): 逐次通訳・同時通訳で**実際に音が出るか**、そしてクラウドと端末内を
 * 何度切り替えても必ずクラウドへ移行できるか。
 *
 * owner 2026-09-17:「ガチャガチャ切り替えた時にクラウドに移行できないことは絶対にないのか。
 * クラウドでもローカルでも、逐次通訳・同時通訳で音が出るのか。コア機能ですからね」。
 *
 * 本物の SpeakController(音声ルート・再生は fake 注入)+ 本物の BoostRuntime/調停器を使い、
 * 「仮想マイクへ PCM が書かれたか」(`playbackPlayers[].written`)を音の証拠にする。
 * 状態機械の網羅探索は `exploreRuntime.test.ts`(発言ログ側)が担当し、ここは音声側の背骨に絞る。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'boost-speak-core-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => harness.userDataDir, isPackaged: false, getLocale: () => 'ja', on: () => undefined },
  dialog: { showErrorBox: vi.fn(), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  Notification: class { static isSupported(): boolean { return false } }
}))
vi.mock('../../src/main/audioSetup', () => import('../helpers/audioSetupMock'))
vi.mock('../../src/main/settings', () => import('../helpers/settingsMock'))
vi.mock('../../src/main/pipeline/llm', () => import('../helpers/llmModeMock'))
vi.mock('../../src/main/pipeline/translate/realtimeSpeech', () => import('../helpers/realtimeMock'))
vi.mock('../../src/main/speak/voiceAgent', () => import('../helpers/voiceAgentMock'))
// 端末内 lane: 発話の文字化(createListenStt)と翻訳(Apple MT helper)を決定的な fake に差し替える
vi.mock('../../src/main/pipeline/stt', () => import('../helpers/listenSttMock'))
vi.mock('../../src/main/helperProcesses', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...(actual as Record<string, unknown>),
    getMtLane: (lane: string) => ({
      name: `fake-mt-${lane}`,
      async *translateStream(req: { text: string; targetLang: string }): AsyncGenerator<string> {
        yield `${req.targetLang}訳:${req.text}`
      }
    })
  }
})
// 端末内 lane の TTS(Apple TTS helper)は実プロセスを起こすので fake に差し替える
vi.mock('../../src/main/pipeline/tts', () => {
  /** 16bit PCM / mono / 24kHz の最小 WAV。製品は形式を解析できない音声を再生せず警告するので、実形式で返す */
  const wav = (samples: number): Buffer => {
    const dataLength = samples * 2
    const buffer = Buffer.alloc(44 + dataLength)
    buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + dataLength, 4); buffer.write('WAVE', 8)
    buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
    buffer.writeUInt32LE(24_000, 24); buffer.writeUInt32LE(48_000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34)
    buffer.write('data', 36); buffer.writeUInt32LE(dataLength, 40)
    for (let i = 0; i < samples; i += 1) buffer.writeInt16LE(((i % 200) - 100) * 100, 44 + i * 2)
    return buffer
  }
  const fake = { name: 'fake-tts', async synthesize(): Promise<Buffer> { return wav(2_400) }, cancel(): void { /* noop */ } }
  return { createTts: () => fake, createLocalTts: () => fake }
})
vi.mock('@edition/main', () => ({
  EDITION: 'personal',
  createCommercialEdition: () => ({
    relay: null, managedLlm: null, install: () => undefined, setBillingEventSink: () => undefined,
    hydrateCredential: async () => undefined, replaceDirectProviderCredential: async () => undefined,
    recoverPurchase: async () => undefined, handleDeepLink: async () => undefined
  })
}))

import { resetAudioSetupMock } from '../helpers/audioSetupMock'
import { listenSessions, resetListenSttMock } from '../helpers/listenSttMock'
import { resetSettingsMock } from '../helpers/settingsMock'
import { resetLlmModeMock, setLlmPlan } from '../helpers/llmModeMock'
import { resetRealtimeMock, sessions } from '../helpers/realtimeMock'
import { resetVoiceAgentMock } from '../helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController, type SpeakControllerHarness } from '../helpers/speakController'
import { setLanguageRuntime, setListen, setPrepareFeatureStart, setSpeak } from '../../src/main/runtime/compositionState'
import {
  bootCloudAuthority, bootCommercialEdition, bootProcessingStateOwner, meetingStartedForBoost,
  processingSnapshot, setMeetingProcessingMode
} from '../../src/main/runtime/BillingRuntime'
import { getCloudHealth } from '../../src/main/cloudHealth'
import { setOpenAiCredentialAccessBlocked, setStoredOpenAiApiKey } from '../../src/main/credentials'
import { getProcessingMode } from '../helpers/llmModeMock'

/** Boost 調停は listen の port を通るので、音声側の背骨では lane を宣言する最小の listen を使う */
const CLOUD_LANES = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud' } as const
const LOCAL_LANES = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' } as const
const IDLE_LANES = { remoteStt: 'idle', myStt: 'idle', translation: 'idle', minutes: 'idle' } as const

class MinimalListen {
  listening = false
  status = { listening: false, sttReady: true, processingState: undefined as unknown } as never
  getStatus(): never { return { ...(this.status as object), listening: this.listening } as never }
  getLangs(): { meetingLang: string; myLang: string } { return { meetingLang: 'en', myLang: 'ja' } }
  onCoreLanesChanged?: () => void
  setProcessingDegradedSink(): void { /* noop */ }
  setProcessingState(state: unknown): void { (this.status as { processingState: unknown }).processingState = state }
  setBoostDegraded(): void { /* noop */ }
  currentMeetingId(): string | null { return this.listening ? 'meeting-speak' : null }
  announceMessage(): void { /* noop */ }
  logMeetingMeta(): void { /* noop */ }
  async refreshProviders(): Promise<void> { /* provider の実効モードは llmModeMock が持つ */ }
  async refreshMinutesProvider(): Promise<boolean> { return getProcessingMode() === 'cloud' }
  async restartSttForProviderChange(): Promise<void> { /* STT は音声背骨の対象外 */ }
  holdProviderEffectsUntilProcessingCommit(): void { /* noop */ }
  releaseProviderEffectsAfterProcessingCommit(): void { /* noop */ }
  providerEffectsHeld(): boolean { return false }
  processingLaneSnapshot(): typeof IDLE_LANES | typeof CLOUD_LANES | typeof LOCAL_LANES {
    if (!this.listening) return IDLE_LANES
    return getProcessingMode() === 'cloud' ? CLOUD_LANES : LOCAL_LANES
  }
  cloudCoreReady(): boolean { return this.listening && getProcessingMode() === 'cloud' }
  getTranscriptSegments(): unknown[] { return [] }
}

let listen: MinimalListen
let speak: SpeakControllerHarness
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }

/** 音の証拠: 仮想マイクへ PCM が書かれたか */
const audioWritten = (): number => speak.playbackPlayers.reduce((n, p) => n + p.written.length, 0)

async function boot(): Promise<void> {
  resetAudioSetupMock(); resetSettingsMock({ processingMode: 'local', uiLanguage: 'ja' })
  resetLlmModeMock(); setLlmPlan('cloud'); resetRealtimeMock(); resetVoiceAgentMock(); resetListenSttMock()
  process.env.OPENAI_API_KEY = 'sk-speak-core'
  listen = new MinimalListen()
  speak = makeSpeakController({ cloudSttAvailable: true })
  setListen(listen as never); setSpeak(speak.controller); setLanguageRuntime(null); setPrepareFeatureStart(async () => true)
  setStoredOpenAiApiKey('sk-speak-core'); setOpenAiCredentialAccessBlocked(false)
  ;(getCloudHealth() as unknown as { listeners: unknown[] }).listeners.length = 0
  bootCommercialEdition({ processingMode: 'local' } as never)
  bootProcessingStateOwner({ personalSessionSettleMs: 20_000 })
  bootCloudAuthority()
  getCloudHealth().refresh()
  await flush()
  // 会議開始(Boost の scope を active にする)。音声の背骨は会議中の挙動
  listen.listening = true
  await meetingStartedForBoost()
  await flush()
}

/** 逐次通訳(PTT): 押す → 訳が返る → 仮想マイクへ音が出る */
async function probeConsecutive(): Promise<{ started: boolean; audio: boolean }> {
  // S8-4: 直前の再生完了から 500ms 以内に届いた chunk は「前の発話の残り」として破棄される
  // (DONE_CHUNK_GUARD_MS)。実利用では hold→発話→離すに必ず 500ms 以上かかるので、
  // 試験も同じ前提へ合わせる(合わせないと 2 発話目以降が常に無音に見える)
  await new Promise((resolve) => setTimeout(resolve, 550))
  const before = audioWritten()
  speak.controller.onFnHold()
  try { await vi.waitFor(() => expect(speak.controller.phaseNow()).not.toBe('idle'), { timeout: 2_000 }) } catch { /* 下で診断する */ }
  const started = speak.controller.phaseNow() !== 'idle'
  if (!started) console.log('probeConsecutive: phase=idle のまま。onMessage=', speak.onMessage.mock.calls.map((c) => String(c[0])).slice(-3))
  // クラウド lane は Realtime セッション、端末内 lane は STT セッションが発話源
  sessions.at(-1)?.emit({ kind: 'audio', pcm: Buffer.alloc(960, 7) })
  listenSessions.at(-1)?.emit({ utteranceId: 'speak-1', text: 'こんにちは', isFinal: true, lang: 'ja', startMs: 0, endMs: 900 })
  await flush()
  // 確定タップ(公開 API)。ここで訳が仮想マイクへ送出される
  speak.controller.onHotkeyTap()
  try { await vi.waitFor(() => expect(audioWritten()).toBeGreaterThan(before)) } catch { /* 検査は下で行う */ }
  const audio = audioWritten() > before
  // 自然終了(再生完了)で idle へ戻す。barge-in(cancel)で終わらせると次の発話が別条件になる
  speak.controller.onPlaybackDone()
  await flush()
  // 端末内 lane は harness に TTS/LLM が無く speaking へ到達しないことがある。
  // 次の操作(provider 切替は speak の idle 境界を待つ=S20-1)を塞がないよう必ず idle へ戻す
  if (speak.controller.phaseNow() !== 'idle') { speak.controller.cancel(); await flush() }
  return { started, audio }
}

describe('コア機能の背骨(音声): 逐次通訳・同時通訳で音が出る / 何度切り替えてもクラウドへ移行できる', () => {
  beforeAll(() => { vi.stubGlobal('fetch', async () => ({ ok: true, status: 200 })) })
  afterAll(() => { vi.unstubAllGlobals(); delete process.env.OPENAI_API_KEY })
  beforeEach(async () => { await boot() })
  afterEach(() => { cleanupSpeakControllers(); vi.clearAllMocks() })

  it('A1 端末内モードで逐次通訳の音が仮想マイクへ出る', async () => {
    expect(getProcessingMode()).toBe('local')
    const probe = await probeConsecutive()
    expect(probe.started, '端末内モードで録音フェーズへ入らない').toBe(true)
    expect(probe.audio, '端末内モードで逐次通訳の音が出ない').toBe(true)
  })

  it('A2 クラウドへ移行してからも逐次通訳の音が出る', async () => {
    await setMeetingProcessingMode('cloud')
    expect(processingSnapshot().kind).toBe('boost_active')
    expect(getProcessingMode()).toBe('cloud')
    const probe = await probeConsecutive()
    expect(probe.audio, 'クラウドモードで逐次通訳の音が出ない').toBe(true)
  })

  it('A3 同時通訳を開始でき、停止で必ず idle へ戻る(クラウド)', async () => {
    await setMeetingProcessingMode('cloud')
    const started = await speak.controller.startLive()
    expect(started, '同時通訳を開始できない').toBe(true)
    expect(speak.controller.phaseNow()).toBe('live')
    await speak.controller.stopLive()
    expect(speak.controller.phaseNow()).toBe('idle')
  })

  it('A4 クラウド↔端末内を 5 往復ガチャガチャしても、毎回クラウドへ移行でき、そのたびに音が出る', { timeout: 120_000 }, async () => {
    const failures: string[] = []
    for (let round = 1; round <= 5; round += 1) {
      await setMeetingProcessingMode('cloud')
      const cloudKind = processingSnapshot().kind
      if (cloudKind !== 'boost_active') failures.push(`round ${round}: クラウドへ移行できない(${cloudKind})`)
      if (getProcessingMode() !== 'cloud') failures.push(`round ${round}: 実効 provider が cloud にならない`)
      const cloudProbe = await probeConsecutive()
      if (!cloudProbe.started) failures.push(`round ${round}: クラウドで PTT が受理されない`)
      if (!cloudProbe.audio) failures.push(`round ${round}: クラウドで音が出ない`)

      await setMeetingProcessingMode('local')
      const localKind = processingSnapshot().kind
      if (localKind !== 'local') failures.push(`round ${round}: 端末内へ戻れない(${localKind})`)
      if (getProcessingMode() !== 'local') failures.push(`round ${round}: 実効 provider が local にならない`)
      const localProbe = await probeConsecutive()
      if (!localProbe.started) failures.push(`round ${round}: 端末内で PTT が受理されない`)
      if (!localProbe.audio) failures.push(`round ${round}: 端末内で音が出ない`)
    }
    expect(failures, failures.join('\n')).toEqual([])
  })

  it('A5 同時通訳の最中にクラウドを解除しても、同時通訳は止まり、もう一度クラウドへ移行できる', { timeout: 60_000 }, async () => {
    await setMeetingProcessingMode('cloud')
    expect(await speak.controller.startLive()).toBe(true)
    await setMeetingProcessingMode('local')
    expect(speak.controller.phaseNow(), '同時通訳が止まらない').toBe('idle')
    await setMeetingProcessingMode('cloud')
    expect(processingSnapshot().kind, '解除後にクラウドへ戻れない').toBe('boost_active')
    const probe = await probeConsecutive()
    expect(probe.audio, '復帰後に音が出ない').toBe(true)
  })

  /**
   * 未決(2026-09-17): 発話中の取消(barge-in)や未完了の発話を cancel した**直後の 1 発話**だけ、
   * 訳音声が仮想マイクへ出ない(2 回目からは出る)。原因が製品か harness かを決められない:
   * この harness の `admitConsecutiveUtterance` は production の MeetingRuntimeCoordinator の
   * 代役(tests/helpers/speakController.ts のコメント)で、epoch の進め方が本物と同じとは限らない。
   * 実機(署名済み build)で「通訳を取り消してすぐ次を喋る」を試し、相手に届くかを確認してから判定する。
   */
  it('A6 barge-in(発話中の取消)の直後の発話でも音が出る', { timeout: 60_000 }, async () => {
    await setMeetingProcessingMode('cloud')
    const first = await probeConsecutive()
    expect(first.audio).toBe(true)
    speak.controller.onFnHold()
    await vi.waitFor(() => expect(speak.controller.phaseNow()).toBe('recording'))
    speak.controller.cancel()
    await flush()
    const next = await probeConsecutive()
    expect(next.audio, 'barge-in 直後の発話で音が出ない').toBe(true)
  })
})
