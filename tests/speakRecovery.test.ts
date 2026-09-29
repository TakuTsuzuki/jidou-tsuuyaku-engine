import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pcm16ToWav } from '@shared/wav'
import { AiAudioRecorder } from '../src/main/speak/aiAudio'
import { config } from '../src/main/config'
import { DELIVERY_NOTE_UNDELIVERED } from '@shared/speakDelivery'

// Provider choice tests use controlled local readiness, never this Mac's XPC/assets.
vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  probeAppleSpeechReadiness: vi.fn(async () => 'installed'),
  AppleSpeechStt: (await import('./helpers/localWhisperMock')).AppleSpeechStt
}))

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/translate/appleMt', async () => ({
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
vi.mock('../experimental/whisper/localWhisper', () => import('./helpers/localWhisperMock'))
vi.mock('../src/main/pipeline/tts', () => import('./helpers/ttsMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { audioStatus, isVirtualMicInUse, resetAudioSetupMock } from './helpers/audioSetupMock'
import { routeOff, routeOn, resetRouteMock } from './helpers/routeMock'
import { getLlm, getProcessingMode, resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetTranslatorMock, setTranslatorStreamFactory } from './helpers/translatorMock'
import { resetLocalWhisperMock, setSttStartError, sttSessions } from './helpers/localWhisperMock'
import { resetTtsMock, synthesize } from './helpers/ttsMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetVoiceAgentMock, voiceAgentStarts } from './helpers/voiceAgentMock'
import { fakeContextStore } from './helpers/fakeContextStore'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import { createEpochRegistry } from '../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator } from '../src/main/runtime/MeetingRuntimeCoordinator'
import { UtteranceScope } from '../src/main/runtime/UtteranceScope'
import { admitSpeechUtterance } from '../src/main/speak/utteranceAdmission'
import {
  ConsecutiveInterpreter,
  type ConsecutiveInterpreterDeps
} from '../src/main/speak/consecutive'

import type { ConsecutiveReadiness } from '../src/main/speak'
import { startFailureGuard } from '@shared/translationGuard'

/** S4-7: 開始準備の結果(拒否は理由つき)。READY/NOT_READY は旧 true/false と同じ意味 */
const READY: ConsecutiveReadiness = { ready: true }
const NOT_READY: ConsecutiveReadiness = { ready: false }

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

beforeEach(() => {
  resetAudioSetupMock()
    resetRouteMock()
  resetLlmMock(null)
  resetRealtimeMock()
  resetTranslatorMock()
  resetLocalWhisperMock()
  resetTtsMock()
  resetSettingsMock()
  resetVoiceAgentMock()
})

afterEach(() => {
  cleanupSpeakControllers()
  delete process.env.OPENAI_API_KEY
  delete process.env.JIDO_E2E
  delete process.env.JIDO_E2E_FEED_DEVICE
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('S8-5/R10: TTS結果が空でもspeakingに固着しない', () => {
  it('S64: local逐次通訳は先頭16k frameを保持し、Realtime用24kを要求しない', async () => {
    const { controller } = makeSpeakController({ langs: { myLang: 'zh', meetingLang: 'en' } })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    const first = new Int16Array(800).fill(321).buffer
    controller.pushAudio({
      speakInput16: first,
      get realtimeInput24(): ArrayBuffer { throw new Error('local-realtime-conversion') }
    })
    expect(sttSessions[0].sendAudio).toHaveBeenCalledExactlyOnceWith(Buffer.from(first))
  })

  it('空WAVなら即idleへ復帰する(playback-doneが来ない経路)', async () => {
    resetTtsMock(Buffer.alloc(0))
    const { controller } = makeSpeakController()

    await controller.commitText('こんにちは')

    expect(synthesize).toHaveBeenCalled()
    expect(controller.phaseNow()).toBe('idle')
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } })
  })

  it('S33-4b: 通常のWAVはspeakingでネイティブ再生(speak-tts)へ送出し、排水完了でidleへ戻す', async () => {
    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    const { controller, playbackPlayers } = makeSpeakController()

    await controller.commitText('こんにちは')

    expect(controller.phaseNow()).toBe('speaking')
    // playTtsのsink解決(deviceStatus)は非同期
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))
    const tts = playbackPlayers[0]
    expect(tts.session).toBe('speak-tts')
    expect(tts.device).toBe('NinjaMic 16ch')
    expect(tts.inputRate).toBe(16_000)
    expect(tts.written.length).toBeGreaterThan(0)
    expect(tts.ended).toBe(true)
    expect(controller.phaseNow()).toBe('speaking')

    // 排水完了→idle(R10: mainがネイティブ再生の完了を直接検知して駆動する)
    tts.handlers.onDrained({ playedFrames: 16_000 })
    expect(controller.phaseNow()).toBe('idle')
    expect(controller.getState()).toMatchObject({ phase: 'idle', terminal: {
      kind: 'playback', outcome: { kind: 'playback-completed' }
    } })
  })

  it('S33-4b barge-in: speaking中のcancelはTTSのネイティブ再生を即時停止する', async () => {
    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    const { controller, playbackPlayers } = makeSpeakController()

    await controller.commitText('こんにちは')
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))

    controller.cancel()
    expect(playbackPlayers[0].aborted).toBe(true)
    expect(controller.phaseNow()).toBe('idle')
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
  })

  it('S33-4b フェイルクローズ: 解析不能なWAVはヘルパーへ流さず即idleへ復帰する(R10)', async () => {
    resetTtsMock(Buffer.from('fake-wav-bytes')) // WAVヘッダなし
    const { controller, playbackPlayers, onMessage } = makeSpeakController()

    await controller.commitText('こんにちは')
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))

    expect(playbackPlayers).toHaveLength(0)
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('再生できません'))
    expect(controller.getState()).toMatchObject({ phase: 'idle', terminal: {
      kind: 'playback', outcome: { kind: 'undelivered', reason: 'route-closed' }
    } })
  })

  it('C7(監査 2026-09-24): 相手へ1バイトも流れなかった発話は、完了通知の経路で決着しても本文に未送出の注記を付ける', async () => {
    resetTtsMock(Buffer.from('fake-wav-bytes')) // WAVヘッダなし=route-closed
    const { controller, onSpoken } = makeSpeakController()

    await controller.commitText('こんにちは')
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))

    // 最初の記録(再生キューへ入れた全文)を、同じidで未送出の注記付きへ補正する
    const [first] = onSpoken.mock.calls
    const recorded = onSpoken.mock.calls.at(-1)
    expect(onSpoken.mock.calls.length).toBeGreaterThan(1)
    expect(recorded?.[0]).toBe(first[0])
    expect(recorded?.[2]).toBe(`${first[2]}${DELIVERY_NOTE_UNDELIVERED}`)
    expect(recorded?.[4]).toMatchObject({ kind: 'undelivered', reason: 'route-closed' })
  })

  it('S19-2: 一括WAVの送出時刻から再生尺までをAI送出区間に記録する', async () => {
    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    const { controller } = makeSpeakController()
    const now = vi.spyOn(Date, 'now').mockReturnValue(50_000)

    await controller.commitText('こんにちは')

    expect(controller.aiOutIntervals()).toEqual([{ startMs: 50_000, endMs: 51_000 }])
    now.mockRestore()
  })

  it('A-16: cancel後に旧TTSが逆順完了しても新発話の再生を置き換えない', async () => {
    const oldTts = deferred<Buffer>()
    const newTts = deferred<Buffer>()
    const wav = Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000))
    synthesize
      .mockImplementationOnce(() => oldTts.promise)
      .mockImplementationOnce(() => newTts.promise)
    const { controller, playbackPlayers, onSpoken } = makeSpeakController()

    const oldCompletion = controller.commitText('old utterance')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    controller.cancel()
    controller.cancel() // duplicate cancel must remain idempotent

    const newCompletion = controller.commitText('new utterance')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(2))
    newTts.resolve(wav)
    await newCompletion
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))

    oldTts.resolve(wav)
    await oldCompletion
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(playbackPlayers).toHaveLength(1)
    expect(playbackPlayers[0].written.length).toBeGreaterThan(0)
    expect(onSpoken).toHaveBeenCalledTimes(1)
    expect(onSpoken).toHaveBeenCalledWith(
      expect.any(String),
      'new utterance',
      'new utterance',
      undefined
    )
    expect(controller.phaseNow()).toBe('speaking')
  })
})

/**
 * S52-12の単体ハーネス: ConsecutiveInterpreterへフェイクdepsを直接注入し、
 * ルート進入(enterRoute)の呼び出し・失敗経路をコーディネータ実装なしで検証する。
 */
function makeConsecutiveHarness(overrides: Partial<ConsecutiveInterpreterDeps> = {}): {
  deps: ConsecutiveInterpreterDeps
  interpreter: ConsecutiveInterpreter
} {
  const epochs = createEpochRegistry()
  const meeting = epochs.openExpected({ kind: 'meeting', resourceId: 'consecutive-unit' }, null)
  if (!meeting.ok) throw new Error('consecutive unit meeting admission failed')
  let expectedUtteranceEpoch: number | null = null
  let phase: ReturnType<ConsecutiveInterpreterDeps['phaseNow']> = 'idle'
  const deps: ConsecutiveInterpreterDeps = {
    win: () => null,
    getLangs: () => ({ myLang: 'ja', meetingLang: 'en' }),
    store: fakeContextStore(),
    phaseNow: () => phase,
    setState: vi.fn((s) => {
      phase = s.phase
    }),
    getRt: () => null,
    setRt: vi.fn(),
    rtAudioBytesNow: () => 0,
    addRtAudioBytes: vi.fn(),
    noteRtEvent: vi.fn(),
    lastRtEventAt: () => 0,
    sendRealtimeAudio: () => true,
    sendTtsAudio: vi.fn(() => true),
    endStreamPlayback: vi.fn(),
    buildContext: () => '',
    prepareMode: () => Promise.resolve(false),
    relayAvailable: () => false,
    targetLang: () => 'en',
    startToken: () => new AbortController().signal,
    startSuperseded: () => false,
    enterRoute: vi.fn(async () => ({ ready: true as const })),
    exitRoute: vi.fn(),
    armVirtualMicHealthCheck: vi.fn(),
    armSpeakingWatchdog: vi.fn(),
    cancel: vi.fn(),
    admitUtterance: (id) => {
      const opened = UtteranceScope.create(epochs, meeting.token, id, expectedUtteranceEpoch)
      if (!opened.ok) return null
      expectedUtteranceEpoch = opened.scope.token.epoch
      return opened.scope
    },
    onMessage: vi.fn(),
    ...overrides
  }
  return { deps, interpreter: new ConsecutiveInterpreter(deps) }
}

describe('S52-12: Speakバー直接発話(commitText)も仮想マイク経路に乗る', () => {
  const wav = () => Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000))

  it('録音経路(startRecording)と同じくenterRoute→健全性チェックを踏んでから発話する', async () => {
    resetTtsMock(wav())
    const { deps, interpreter } = makeConsecutiveHarness()

    await interpreter.commitText('こんにちは')

    expect(deps.enterRoute).toHaveBeenCalledTimes(1)
    expect(deps.armVirtualMicHealthCheck).toHaveBeenCalledTimes(1)
    expect(deps.sendTtsAudio).toHaveBeenCalledTimes(1)
  })

  it('enterRoute例外時はTTSを再生せず、通知・ルート復元してidleへ戻る(録音経路のcatchと同型)', async () => {
    resetTtsMock(wav())
    const { deps, interpreter } = makeConsecutiveHarness({
      enterRoute: vi.fn().mockRejectedValue(new Error('route enter failed'))
    })

    await interpreter.commitText('こんにちは')

    expect(synthesize).not.toHaveBeenCalled()
    expect(deps.sendTtsAudio).not.toHaveBeenCalled()
    expect(deps.onMessage).toHaveBeenCalledWith(expect.stringContaining('route enter failed'))
    expect(deps.exitRoute).toHaveBeenCalled()
    expect(deps.setState).toHaveBeenCalledWith({ phase: 'idle', terminal: { kind: 'failed' } })
  })

  // S-A1/S4-7(2026-09-29 決定): 経路を準備できなければ、逐次通訳は始めずに理由つきで断る。
  // 旧挙動(続行)は生声が相手へ届き、訳音声は誰も読まない仮想マイクへ流れるのに「通訳中」に見えた
  it('ルートを準備できなければ直接発話も送話せず、経路を戻して理由つきの not_started で終える', async () => {
    resetTtsMock(wav())
    const guard = startFailureGuard('audio_route_lease_busy')
    const { deps, interpreter } = makeConsecutiveHarness({ enterRoute: vi.fn(async () => ({ ready: false as const, guard })) })

    await interpreter.commitText('こんにちは')

    expect(synthesize).not.toHaveBeenCalled()
    expect(deps.sendTtsAudio).not.toHaveBeenCalled()
    expect(deps.armVirtualMicHealthCheck).not.toHaveBeenCalled()
    expect(deps.exitRoute).toHaveBeenCalled()
    expect(deps.setState).toHaveBeenLastCalledWith({ phase: 'idle', terminal: { kind: 'not_started', guard } })
  })

  it('ルートを準備できなければ収録も始めず、経路を戻して理由つきの not_started で終える', async () => {
    const guard = startFailureGuard('audio_route_driver_outdated')
    const { deps, interpreter } = makeConsecutiveHarness({ enterRoute: vi.fn(async () => ({ ready: false as const, guard })) })

    await interpreter.startRecording()

    expect(sttSessions).toHaveLength(0)
    expect(deps.setState).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'recording' }))
    expect(deps.exitRoute).toHaveBeenCalled()
    expect(deps.setState).toHaveBeenLastCalledWith({ phase: 'idle', terminal: { kind: 'not_started', guard } })
  })

  it('本体: 経路の切替に失敗した逐次通訳は Realtime を開かず、理由(route_unavailable)つきで断って既定入力を戻す', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    routeOn.mockResolvedValueOnce({ ok: false, realMicName: null, reason: 'route unavailable' })
    const { controller } = makeSpeakController()

    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({ phase: 'idle', terminal: { kind: 'not_started' } }))

    expect(sessions).toHaveLength(0)
    expect(controller.getState()).toMatchObject({ terminal: { kind: 'not_started', guard: { reason: 'route_unavailable' } } })
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
  })

  it('統合: commitTextで既定入力を仮想マイクへ切替え、排水完了のidle復帰で復元する', async () => {
    resetTtsMock(wav())
    const { controller, playbackPlayers } = makeSpeakController()

    await controller.commitText('こんにちは')

    expect(routeOn).toHaveBeenCalledTimes(1)
    expect(controller.phaseNow()).toBe('speaking')
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))
    playbackPlayers[0].handlers.onDrained({ playedFrames: 16_000 })
    expect(controller.phaseNow()).toBe('idle')
    // 退出は既存のidle遷移(setStateのexitRoute)が行う=新しい退出経路を作らない
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
  })

  it('統合: 空文字の直接発話はルートへ入らずidleのまま', async () => {
    const { controller } = makeSpeakController()

    await controller.commitText('   ')

    expect(routeOn).not.toHaveBeenCalled()
    expect(controller.phaseNow()).toBe('idle')
  })

  it('統合(R11-2): 直接発話でも仮想マイク健全性チェックが張られ、会議アプリ未読を警告する', async () => {
    vi.useFakeTimers()
    resetTtsMock(wav())
    isVirtualMicInUse.mockResolvedValue(false)
    const { controller, onMessage } = makeSpeakController()

    await controller.commitText('こんにちは')
    expect(controller.phaseNow()).toBe('speaking')
    await vi.advanceTimersByTimeAsync(config.speak.routeHealth.firstCheckMs)

    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('仮想マイクを読んでいません'))
  })
})

describe('S52-11: TTS失敗を無言にしない', () => {
  it('synthesize例外は通知を出してidleへ戻り、ルートも復元する', async () => {
    synthesize.mockRejectedValueOnce(new Error('tts boom'))
    const { controller, onMessage, playbackPlayers } = makeSpeakController()

    await controller.commitText('こんにちは')

    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('音声合成に失敗'))
    expect(controller.phaseNow()).toBe('idle')
    expect(playbackPlayers).toHaveLength(0)
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
  })
})

describe('OWNER 2026-09-10: 翻訳失敗で原文を自動送話しない', () => {
  for (const failure of ['exception', 'empty', 'refusal', 'unavailable'] as const) {
    it(`${failure}: 原文と未送出を残し、TTSと送達追跡を開始しない`, async () => {
      resetLlmMock(failure === 'unavailable' ? null : { local: true })
      setTranslatorStreamFactory(() => (async function* () {
        if (failure === 'exception') throw new Error('translate failed')
        if (failure === 'refusal') yield "I'm sorry, but I cannot help with that request."
      })())
      const { controller, onSpoken, onMessage, playbackPlayers } = makeSpeakController()
      controller.onHotkeyTap()
      await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
      sttSessions[0].emit({ utteranceId: 'test-utterance', startMs: 0, text: 'これを勝手に送らない', lang: 'ja', isFinal: true })
      controller.onHotkeyTap()
      await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
      expect(synthesize).not.toHaveBeenCalled()
      expect(playbackPlayers).toHaveLength(0)
      expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('送話しませんでした'))
      expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } })
      expect(onSpoken).toHaveBeenCalledWith(
        expect.any(String), 'これを勝手に送らない', '', expect.anything(),
        expect.objectContaining({ kind: 'undelivered', lastFact: 'none' }),
        expect.objectContaining({ kind: 'failed' })
      )
    })
  }
})

describe('S43-6: 発話取消を翻訳providerへ伝える', () => {
  it('cancelは実行中翻訳をabortし、その遅延結果を送話しない', async () => {
    resetLlmMock({ local: true })
    let signal: AbortSignal | undefined
    const result = deferred<string>()
    setTranslatorStreamFactory(req => (async function* () {
      signal = req.signal
      yield await result.promise
    })())
    const { controller, onSpoken, playbackPlayers } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sttSessions[0].emit({ utteranceId: 'test-utterance', startMs: 0, text: '取り消す発話', lang: 'ja', isFinal: true })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('translating'))
    await vi.waitFor(() => expect(signal?.aborted).toBe(false))
    controller.cancel()
    expect(signal?.aborted).toBe(true)
    result.resolve('cancelled translation')
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
    expect(onSpoken).not.toHaveBeenCalled()
    expect(playbackPlayers).toHaveLength(0)
  })
})

describe('A-16: cancelled utterance ABA', () => {
  it('watchdog復旧も発話scopeを失効させ、遅着TTSを再生しない', async () => {
    vi.useFakeTimers()
    const epochs = createEpochRegistry()
    const meeting = epochs.openExpected({ kind: 'meeting', resourceId: 'watchdog' }, null)
    if (!meeting.ok) throw new Error('meeting admission failed')
    let scope: UtteranceScope | null = null
    const { controller, playbackPlayers } = makeSpeakController({
      admitUtterance: (id) => {
        const opened = UtteranceScope.create(epochs, meeting.token, id, null)
        if (!opened.ok) return null
        scope = opened.scope
        return scope
      }
    })
    const tts = deferred<Buffer>()
    synthesize.mockReturnValueOnce(tts.promise)
    const completion = controller.commitText('待機中の発話')
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('speaking')
    expect(scope!.canCommit()).toBe(true)
    await vi.advanceTimersByTimeAsync(config.speak.phaseTimeoutMs.speaking)
    expect(controller.phaseNow()).toBe('idle')
    expect(scope!.canCommit()).toBe(false)
    tts.resolve(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    await completion
    expect(playbackPlayers).toHaveLength(0)
  })

  it('旧STTのcloseが遅れて完了しても次の録音の入力を切断しない', async () => {
    const oldClose = deferred<void>()
    const { controller } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    const first = sttSessions[0]
    first.emit({ utteranceId: 'test-utterance', text: '前の発話', lang: 'ja', isFinal: true, startMs: 0, endMs: 100 })
    first.close.mockReturnValue(oldClose.promise)
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(first.close).toHaveBeenCalled())
    controller.cancel()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sttSessions).toHaveLength(2))
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    oldClose.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.pushAudio({ speakInput16: new Int16Array(320).buffer, realtimeInput24: new Int16Array(480).buffer })
    expect(sttSessions[1].sendAudio).toHaveBeenCalledTimes(1)
    expect(sttSessions[1].close).not.toHaveBeenCalled()
  })

  it('u1のlate MT delta/finalをu2 translating中の表示・TTSへ混入させない', async () => {
    const oldDelta = deferred<string>()
    const oldFinal = deferred<string>()
    const newDelta = deferred<string>()
    const newFinal = deferred<string>()
    const started = [deferred<void>(), deferred<void>()]
    const streams = [
      { delta: oldDelta.promise, final: oldFinal.promise },
      { delta: newDelta.promise, final: newFinal.promise }
    ]
    let streamIndex = 0
    setTranslatorStreamFactory(() => {
      const index = streamIndex++
      return (async function* () {
        started[index].resolve()
        yield await streams[index].delta
        yield await streams[index].final
      })()
    })
    // local=true avoids the realtime lane; cloud processing still selects LlmTranslator.
    resetLlmMock({ local: true })
    const store = fakeContextStore()
    const { controller, onSpoken } = makeSpeakController({ store })

    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sttSessions[0].emit({ utteranceId: 'test-utterance', startMs: 0, text: 'old source', isFinal: true, lang: 'ja' })
    controller.onHotkeyTap()
    await started[0].promise
    expect(controller.phaseNow()).toBe('translating')

    controller.cancel()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sttSessions).toHaveLength(2))
    sttSessions[1].emit({ utteranceId: 'test-utterance', startMs: 0, text: 'new source', isFinal: true, lang: 'ja' })
    controller.onHotkeyTap()
    await started[1].promise
    newDelta.resolve('NEW')
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({
      phase: 'translating', source: 'new source', partial: 'NEW'
    }))

    oldDelta.resolve('OLD')
    oldFinal.resolve('-FINAL')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(controller.getState()).toMatchObject({
      phase: 'translating', source: 'new source', partial: 'NEW'
    })

    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    newFinal.resolve('')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledWith('NEW', { lang: 'en' }))
    expect(synthesize).not.toHaveBeenCalledWith(expect.stringContaining('OLD'), expect.anything())
    expect(store.addStylePair).toHaveBeenCalledTimes(1)
    expect(store.addStylePair).toHaveBeenCalledWith(expect.objectContaining({
      source: 'new source', target: 'NEW'
    }))
    expect(onSpoken).toHaveBeenCalledTimes(1)
  })

  it('resetが旧TTS tokenを同期invalidateし、reset後の新発話だけを再生する', async () => {
    const epochs = createEpochRegistry()
    const runtime = new MeetingRuntimeCoordinator(epochs, 'speak-reset-integration')
    await runtime.start(async ({ activate }) => { activate({}) })
    const oldTts = deferred<Buffer>()
    const wav = Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000))
    synthesize.mockImplementationOnce(() => oldTts.promise).mockResolvedValueOnce(wav)
    const { controller, playbackPlayers, onSpoken } = makeSpeakController({
      admitUtterance: (id) => {
        const admitted = runtime.admitUtterance(id)
        return admitted.ok ? admitted.scope : null
      }
    })

    const oldCompletion = controller.commitText('old before reset')
    await vi.waitFor(() => expect(synthesize).toHaveBeenCalledTimes(1))
    await runtime.reset(async () => undefined)
    oldTts.resolve(wav)
    await oldCompletion

    await controller.commitText('new after reset')
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))
    expect(onSpoken).toHaveBeenCalledTimes(1)
    expect(onSpoken).toHaveBeenCalledWith(
      expect.any(String),
      'new after reset',
      'new after reset',
      undefined
    )
  })
})

describe('R10: ローカルSTTレーンの失敗経路', () => {
  it('録音中のSTTエラーは握りつぶさず、通知してidleへ戻す', async () => {
    const { controller, onMessage } = makeSpeakController()

    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sttSessions).toHaveLength(1)

    sttSessions[0].fail(new Error('whisper died'))

    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('whisper died'))
    expect(controller.phaseNow()).toBe('idle')
  })

  it('録音開始の失敗(whisper-server不在等)を通知し、既定入力を復元する', async () => {
    setSttStartError(new Error('server missing'))
    const { controller, onMessage } = makeSpeakController()

    controller.onHotkeyTap() // void文脈: 旧実装はunhandledRejectionになっていた

    await vi.waitFor(() =>
      expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('server missing'))
    )
    expect(controller.phaseNow()).toBe('idle')
    // enterInterpreterRoute済みなので、失敗時も既定入力を仮想マイクから実マイクへ戻す
    expect(routeOff).toHaveBeenCalled()
  })

  it('ルート切替後のLLM準備例外でも既定入力を復元し、次のPTTを妨げない', async () => {
    getLlm.mockRejectedValueOnce(new Error('llm prepare failed'))
    const { controller, onMessage } = makeSpeakController()

    controller.onFnHold()

    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith(
      expect.stringContaining('llm prepare failed')
    ))
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    expect(controller.phaseNow()).toBe('idle')
  })

  it('idle復帰時の既定入力復元失敗をユーザーへ通知する', async () => {
    const { controller, onMessage } = makeSpeakController()
    controller.onFnHold()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    routeOff.mockRejectedValue(new Error('restore failed'))

    controller.cancel()

    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith(
      expect.stringContaining('restore failed')
    ))
    expect(controller.phaseNow()).toBe('idle')
  })
})

describe('S60-8 standalone speech and terminal state', () => {
  it.each(['recording', 'text'] as const)('journal admission failure cannot start %s or leave a successful idle result', async (entry) => {
    const { controller } = makeSpeakController({
      admitUtterance: () => { throw new Error('synthetic journal unavailable') }
    })
    if (entry === 'recording') controller.onHotkeyTap()
    else await controller.commitText('保存できない発話')
    // S4-7: 収録を始める前の失敗は not_started(「もう一度お話しください」にしない)。
    // 手入力は本文を受け取った後の失敗なので従来どおり failed(手入力の結果はどの画面も terminal を読まない)
    await vi.waitFor(() => expect(controller.getState()).toEqual({
      phase: 'idle', terminal: { kind: entry === 'recording' ? 'not_started' : 'failed' }
    }))
    expect(sttSessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
    expect(synthesize).not.toHaveBeenCalled()
  })

  it.each(['throw', 'reject'] as const)('STT flush %s reports failure and restores the mic without speaking', async (failure) => {
    const { controller, playbackPlayers } = makeSpeakController({ win: false })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    const stt = sttSessions[0]
    stt.emit({ utteranceId: 'test-utterance', startMs: 0, text: 'まだ確定していない', lang: 'ja', isFinal: false })
    stt.flush.mockImplementation(() => {
      if (failure === 'throw') throw new Error('flush failed')
      return Promise.reject(new Error('flush failed'))
    })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } }))
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    expect(stt.close).toHaveBeenCalledOnce()
    expect(playbackPlayers).toHaveLength(0)
    expect(synthesize).not.toHaveBeenCalled()
  })

  it('an old synchronous flush failure cannot cancel the next preparation', async () => {
    const { controller } = makeSpeakController({ win: false })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sttSessions[0].emit({ utteranceId: 'test-utterance', startMs: 0, text: 'old partial', lang: 'ja', isFinal: false })
    sttSessions[0].flush.mockImplementation(() => { throw new Error('old failure') })
    controller.onHotkeyTap()
    controller.cancel()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sttSessions).toHaveLength(2))
    expect(controller.phaseNow()).toBe('recording')
    expect(sttSessions[1].close).not.toHaveBeenCalled()
  })

  it('without a window or meeting, Chinese input uses only the my lane and drains local translated speech', async () => {
    getProcessingMode.mockReturnValue('local')
    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    const runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
    const { controller, playbackPlayers, onSpoken, send } = makeSpeakController({
      win: false,
      langs: { myLang: 'zh', meetingLang: 'en' },
      cloudSttAvailable: false,
      admitUtterance: id => admitSpeechUtterance(runtime, id)
    })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sttSessions).toHaveLength(1)
    expect(sttSessions[0].opts.channel).toBe('my')
    const pcm = new Int16Array([1, 100, -100, 0])
    controller.pushAudio({ speakInput16: pcm.buffer, realtimeInput24: new Int16Array(6).buffer })
    expect(sttSessions[0].sendAudio).toHaveBeenCalledWith(Buffer.from(pcm.buffer))
    sttSessions[0].emit({ utteranceId: 'test-utterance', startMs: 0, text: '请确认明天的会议。', lang: 'zh', isFinal: true })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))
    expect(synthesize).toHaveBeenCalledWith('en訳:请确认明天的会议。', { lang: 'en' })
    expect(onSpoken).toHaveBeenCalledWith(expect.any(String), '请确认明天的会议。', 'en訳:请确认明天的会议。', expect.anything())
    playbackPlayers[0].handlers.onDrained({ playedFrames: 16_000 })
    expect(controller.getState()).toMatchObject({ phase: 'idle', terminal: { kind: 'playback' } })
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    expect(runtime.currentToken()).toBeNull()
    expect(runtime.state()).toBe('Stopped')
    expect(sessions).toHaveLength(0)
    expect(voiceAgentStarts).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })

  it('initial idle has no result; refused readiness (S4-7 not_started) and cancellation have distinct terminal results', async () => {
    const { controller } = makeSpeakController({ win: false })
    expect(controller.getState()).toEqual({ phase: 'idle' })
    controller.beforeConsecutiveStart = async () => NOT_READY
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'not_started' } }))
    const old = deferred<ConsecutiveReadiness>()
    controller.beforeConsecutiveStart = () => old.promise
    controller.onHotkeyTap()
    controller.cancel()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    old.reject(new Error('late readiness failure'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    expect(routeOn).not.toHaveBeenCalled()
  })
})

describe('Language V2: 端末のローカル翻訳可否は逐次通訳だけをguardする', () => {
  it.each(['pointer', 'fn'] as const)('S60-8 %s hold release cancels preparation before it can open the mic', async (entry) => {
    vi.useFakeTimers()
    const ready = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController({ win: false })
    controller.beforeConsecutiveStart = () => ready.promise
    if (entry === 'fn') {
      controller.onFnDown()
      await vi.advanceTimersByTimeAsync(350)
      controller.onFnHold()
      controller.onFnUp()
    } else {
      controller.onPointerHoldStart()
      controller.onPointerHoldEnd()
    }
    ready.resolve(READY)
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('idle')
    expect(sttSessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
  })

  it('S60-8 releasing a hold during route preparation restores the mic without starting STT', async () => {
    const routeReady = deferred<void>()
    const enter = routeOn.getMockImplementation()!
    routeOn.mockImplementationOnce(async () => { await routeReady.promise; return enter() })
    const { controller } = makeSpeakController({ win: false })
    controller.onPointerHoldStart()
    await vi.waitFor(() => expect(routeOn).toHaveBeenCalledOnce())
    controller.onPointerHoldEnd()
    routeReady.resolve()
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    expect(controller.phaseNow()).toBe('idle')
    expect(sttSessions).toHaveLength(0)
  })

  it('S60-8 commit closes mic admission immediately; another tap cancels the pending final', async () => {
    const { controller, playbackPlayers } = makeSpeakController({ win: false })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    const stt = sttSessions[0]
    stt.emit({ utteranceId: 'test-utterance', startMs: 0, text: 'まだ確定していない', lang: 'ja', isFinal: false })
    controller.onHotkeyTap()
    controller.pushAudio({ speakInput16: new Int16Array(800).buffer, realtimeInput24: new Int16Array(1_200).buffer })
    expect.soft(stt.sendAudio).not.toHaveBeenCalled()
    controller.onHotkeyTap()
    expect.soft(controller.phaseNow()).toBe('idle')
    expect.soft(stt.flush).toHaveBeenCalledOnce()
    stt.emit({ utteranceId: 'test-utterance', startMs: 0, text: '取り消した旧確定', lang: 'ja', isFinal: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(synthesize).not.toHaveBeenCalled()
    expect(playbackPlayers).toHaveLength(0)
  })

  it('取消後に開始準備が完了しても録音と入力切替を始めない', async () => {
    const ready = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = () => ready.promise
    controller.onHotkeyTap()
    controller.cancel()
    ready.resolve(READY)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sttSessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
    expect(controller.phaseNow()).toBe('idle')
  })

  it('取消直後に再開始でき、旧準備のfinallyが新準備の重複抑止を解除しない', async () => {
    const oldReady = deferred<ConsecutiveReadiness>()
    const newReady = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    const readiness = vi.fn().mockReturnValueOnce(oldReady.promise).mockReturnValue(newReady.promise)
    controller.beforeConsecutiveStart = readiness
    controller.onHotkeyTap()
    controller.cancel()
    controller.onHotkeyTap()
    expect(readiness).toHaveBeenCalledTimes(2)
    oldReady.resolve(READY)
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.onHotkeyTap()
    expect(readiness).toHaveBeenCalledTimes(2)
    expect(sttSessions).toHaveLength(0)
    newReady.resolve(READY)
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sttSessions).toHaveLength(1)
  })

  it('手入力も準備中の取消で完了し、遅着した許可からTTSを開始しない', async () => {
    const ready = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = () => ready.promise
    const completion = controller.commitText('取消した発話')
    controller.cancel()
    ready.resolve(READY)
    await completion
    expect(synthesize).not.toHaveBeenCalled()
    expect(routeOn).not.toHaveBeenCalled()
  })

  it('手入力の準備が逆順で完了しても新しい発話だけを再生する', async () => {
    const oldReady = deferred<ConsecutiveReadiness>()
    const newReady = deferred<ConsecutiveReadiness>()
    const { controller, onSpoken } = makeSpeakController()
    resetTtsMock(Buffer.from(pcm16ToWav(new Int16Array(16_000), 16_000)))
    controller.beforeConsecutiveStart = vi.fn()
      .mockReturnValueOnce(oldReady.promise).mockReturnValueOnce(newReady.promise)
    const oldCompletion = controller.commitText('古い発話')
    const newCompletion = controller.commitText('新しい発話')
    newReady.resolve(READY)
    await newCompletion
    oldReady.resolve(READY)
    await oldCompletion
    expect(synthesize).toHaveBeenCalledTimes(1)
    expect(synthesize).toHaveBeenCalledWith('新しい発話', expect.anything())
    expect(onSpoken).toHaveBeenCalledTimes(1)
  })

  it('開始準備の例外は通知して閉じ、次の録音を開始できる', async () => {
    const { controller, onMessage } = makeSpeakController()
    controller.beforeConsecutiveStart = vi.fn().mockRejectedValueOnce(new Error('readiness failed'))
      .mockResolvedValue(READY)
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('readiness failed')))
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
  })

  it('開始準備がsettleしなくても15秒で可視失敗し、次のPTTを再試行できる', async () => {
    vi.useFakeTimers()
    const { controller, onMessage } = makeSpeakController()
    const never = vi.fn(() => new Promise<ConsecutiveReadiness>(() => undefined))
    controller.beforeConsecutiveStart = never

    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('タイムアウト'))

    controller.beforeConsecutiveStart = vi.fn().mockResolvedValue(NOT_READY)
    controller.onFnHold()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.beforeConsecutiveStart).toHaveBeenCalledOnce()
  })

  it('未導入のペアでは録音を開始せず、rapid tapも単1回の実測に集約する', async () => {
    const { controller } = makeSpeakController()
    let resolveReadiness!: (readiness: ConsecutiveReadiness) => void
    const beforeConsecutiveStart = vi.fn(() => new Promise<ConsecutiveReadiness>((resolve) => {
      resolveReadiness = resolve
    }))
    controller.beforeConsecutiveStart = beforeConsecutiveStart

    controller.onHotkeyTap()
    controller.onHotkeyTap()
    expect(beforeConsecutiveStart).toHaveBeenCalledTimes(1)
    expect(controller.phaseNow()).toBe('idle')
    expect(sttSessions).toHaveLength(0)

    resolveReadiness(NOT_READY)
    await vi.waitFor(() => expect(beforeConsecutiveStart).toHaveBeenCalledTimes(1))
    expect(controller.phaseNow()).toBe('idle')
    expect(sttSessions).toHaveLength(0)
  })

  it('強制再確認でinstalledのときだけ既存の逐次録音を開始する', async () => {
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = vi.fn().mockResolvedValue(READY)

    controller.onHotkeyTap()

    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sttSessions).toHaveLength(1)
  })
})

describe('S8-10: startRecordingとstartLiveの競合', () => {
  it('未確認のcloud credentialだけではliveを開始しない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onMessage } = makeSpeakController({ cloudSttAvailable: false })

    await expect(controller.startLive()).resolves.toBe(false)

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions).toHaveLength(0)
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('クラウドなし'))
  })

  it('Local選択は進行中のcloud逐次録音を即時失効し、後続PCMを送らない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(sessions).toHaveLength(1)
    controller.pushAudio({ speakInput16: new ArrayBuffer(1_600), realtimeInput24: new ArrayBuffer(2_400) })
    expect(sessions[0].sentAudio).toHaveLength(1)

    await controller.stopForLocalMode()

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions[0].closed).toBe(true)
    controller.pushAudio({ speakInput16: new ArrayBuffer(1_600), realtimeInput24: new ArrayBuffer(2_400) })
    expect(sessions[0].sentAudio).toHaveLength(1)
  })

  it('relay admission待ちでLocalを選ぶと、後着readyからliveを開始しない', async () => {
    const relayAdmission = deferred<boolean>()
    const { controller } = makeSpeakController({
      relay: {
        configured: () => true,
        available: () => false,
        setMode: vi.fn(() => relayAdmission.promise),
        realtimeFactory: vi.fn() as never,
        sttProvider: {} as never
      }
    })

    const starting = controller.startLive()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
    await controller.stopForLocalMode()
    relayAdmission.resolve(true)
    await starting

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
  })

  it('同時通訳の起動待ち中でLocalを選ぶと、後着のliveと仮想マイクを確立しない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    let releaseDeviceLookup!: () => void
    audioStatus.mockImplementationOnce(() => new Promise((resolve) => {
      releaseDeviceLookup = () => resolve({
        defaultInput: 'mic',
        defaultOutput: 'speaker',
        devices: [{ uid: 'mic', name: 'Built-in Mic', inputs: 1, outputs: 0 }]
      })
    }))

    const { controller } = makeSpeakController()
    const starting = controller.startLive()
    await vi.waitFor(() => expect(audioStatus).toHaveBeenCalled())
    await controller.stopForLocalMode()
    releaseDeviceLookup()
    await starting

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
  })

  // relay を Listen へ戻すのは同時通訳の意図の調停(meetingProcessingMode の S3/AP-99)。ここは speak が
  // simul 準備を1回だけ要求し、live を公開しないことを確かめる(旧名「relayをListenへ戻す」は確かめていなかった)
  it('仮想マイクへ切り替えられない時はliveを公開せず、relayへはsimul準備を1回だけ要求する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    routeOn.mockResolvedValueOnce({ ok: false, realMicName: null, reason: 'route unavailable' })
    const relay = {
      configured: () => true,
      available: () => true,
      setMode: vi.fn().mockResolvedValue(true),
      realtimeFactory: vi.fn() as never,
      sttProvider: {} as never
    }
    const { controller, onMessage } = makeSpeakController({ relay })

    await controller.startLive()

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions).toHaveLength(0)
    expect(relay.setMode).toHaveBeenNthCalledWith(1, 'simul')
    expect(relay.setMode).toHaveBeenCalledTimes(1)
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('音声セットアップ'))
    expect(onMessage).not.toHaveBeenCalledWith(expect.stringContaining('同時通訳ON'))
  })

  it('録音開始のawait中にliveが確定したら、録音レーンでliveセッションを上書きしない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    let releaseRecordingRoute!: (v: { ok: boolean; realMicName: string }) => void
    routeOn.mockImplementationOnce(
      () => new Promise((resolve) => (releaseRecordingRoute = resolve))
    )

    const { controller } = makeSpeakController()
    controller.onHotkeyTap() // startRecording開始 → enterInterpreterRouteで待機
    // S6-8(v4): ルート操作は直列キューのため、liveのenterは録音のenter完了後に合流する。
    // 割り込みの成立(liveがrecordingを上書きされない)はセッション数と最終フェーズで検証する
    const living = controller.startLive()
    await new Promise((r) => setTimeout(r, 10))
    releaseRecordingRoute({ ok: true, realMicName: 'Built-in Mic' })
    await living
    await new Promise((r) => setTimeout(r, 10))

    expect(controller.phaseNow()).toBe('live')
    expect(sessions).toHaveLength(1) // 逐次レーンの新セッションが作られていない
    expect(sessions[0].closed).toBe(false)
  })
})

describe('S17-2/S17-3: liveのネイティブ入力', () => {
  it('既定入力がNinjaMicに残留していても実マイクへフォールバックする', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    audioStatus.mockImplementationOnce(async () => ({
      defaultInput: 'vmic',
      defaultOutput: 'speaker',
      devices: [
        { uid: 'vmic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 },
        { uid: 'mic', name: 'Built-in Mic', inputs: 1, outputs: 0 }
      ]
    }))
    const { controller } = makeSpeakController()

    await controller.startLive()

    expect(voiceAgentStarts).toHaveBeenCalledWith('Built-in Mic', sessions[0])
  })

  it('仮想マイク切替前の実マイク名でVoiceAgentを開き、rendererフレームはRTへ送らない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()

    await controller.startLive()
    expect(voiceAgentStarts).toHaveBeenCalledWith('Built-in Mic', sessions[0])
    expect(audioStatus.mock.invocationCallOrder[0]).toBeLessThan(
      routeOn.mock.invocationCallOrder[0]
    )

    controller.pushAudio({
      get speakInput16(): ArrayBuffer { throw new Error('live-speak-conversion') },
      get realtimeInput24(): ArrayBuffer { throw new Error('live-realtime-conversion') }
    })
    expect(sessions[0].sentAudio).toHaveLength(0)
  })

  it('S17-5: live transcriptデルタをS-Tが同一IDのpartial/finalとして配信する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onTranscript } = makeSpeakController()

    await controller.startLive()
    sessions[0].emit({ kind: 'inputTranscript', delta: '予算を' })
    sessions[0].emit({ kind: 'outputTranscript', delta: 'the budget' })
    sessions[0].emit({ kind: 'inputTranscript', delta: '確認します。' })

    expect(onTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ source: '予算を', isFinal: false })
    )
    const final = onTranscript.mock.calls.map(([draft]) => draft).find((draft) => draft.isFinal)
    expect(final).toMatchObject({
      source: '予算を確認します。',
      spoken: 'the budget',
      isFinal: true
    })
  })

  it('S17-6: JIDO_E2E時だけVoiceAgent入力デバイスを上書きする', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    process.env.JIDO_E2E = '1'
    process.env.JIDO_E2E_FEED_DEVICE = 'NinjaMic 16ch'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()

    await controller.startLive()

    expect(voiceAgentStarts).toHaveBeenCalledWith('NinjaMic 16ch', sessions[0])
  })

  it('S17-6: 製品動作ではJIDO_E2E_FEED_DEVICEだけを設定しても無視する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    process.env.JIDO_E2E_FEED_DEVICE = 'NinjaMic 16ch'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()

    await controller.startLive()

    expect(voiceAgentStarts).toHaveBeenCalledWith('Built-in Mic', sessions[0])
  })
})

describe('R12/R14: live中の文脈定期更新', () => {
  it('会話が進んだらcontextRefreshMsごとにupdateContextを送る(変化なしでは送らない)', async () => {
    vi.useFakeTimers()
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    let context = '最初の文脈'
    const store = fakeContextStore({ compressedContext: () => context })
    const { controller } = makeSpeakController({ store })

    await controller.startLive()
    expect(sessions).toHaveLength(1)
    expect(sessions[0].context).toBe('最初の文脈')

    context = '新しい発言を含む文脈'
    await vi.advanceTimersByTimeAsync(config.speak.realtime.contextRefreshMs)
    expect(sessions[0].contextUpdates).toEqual(['新しい発言を含む文脈'])

    // 変化がなければsession.updateを再送しない
    await vi.advanceTimersByTimeAsync(config.speak.realtime.contextRefreshMs)
    expect(sessions[0].contextUpdates).toEqual(['新しい発言を含む文脈'])

    await controller.stopLive()
    context = '停止後の文脈'
    await vi.advanceTimersByTimeAsync(config.speak.realtime.contextRefreshMs * 2)
    expect(sessions[0].contextUpdates).toEqual(['新しい発言を含む文脈'])
  })
})

describe('同時通訳OFFの音声境界', () => {
  it('残音を即時停止し、実マイク復元後だけidleを公開する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const routeRestored = deferred<void>()
    routeOff.mockImplementationOnce(() => routeRestored.promise)
    const { controller, playbackPlayers, onMessage } = makeSpeakController()
    await controller.startLive()
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(480) })
    await vi.waitFor(() => expect(playbackPlayers).toHaveLength(1))

    const stopping = controller.stopLive()

    expect(playbackPlayers[0].aborted).toBe(true)
    expect(controller.phaseNow()).toBe('live')
    expect(onMessage).not.toHaveBeenCalledWith(expect.stringContaining('生声のみに戻しました'))

    routeRestored.resolve()
    await stopping
    expect(controller.phaseNow()).toBe('idle')
    expect(onMessage).toHaveBeenCalledWith('同時通訳OFF: 生声のみに戻しました')
  })

  it('旧live録音writerの遅延closeが次の逐次録音をidleへ戻さない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    const closed = deferred<void>()
    const close = vi.spyOn(AiAudioRecorder.prototype, 'closeLive').mockReturnValueOnce(closed.promise)
    try {
      const stopping = controller.stopLive()
      await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
      controller.cancel()
      resetLlmMock(null)
      getProcessingMode.mockReturnValue('local')
      controller.onHotkeyTap()
      await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
      closed.resolve()
      await stopping
      expect(controller.phaseNow()).toBe('recording')
      expect(onMessage).not.toHaveBeenCalledWith('同時通訳OFF: 生声のみに戻しました')
    } finally {
      closed.resolve()
      close.mockRestore()
    }
  })

  it('実マイク復元を確認できない場合はliveを閉じるが、生声復帰の成功表示はしない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onMessage } = makeSpeakController()
    await controller.startLive()
    routeOff.mockRejectedValueOnce(new Error('restore failed'))

    // 復元が確認できないので stopLive は失敗として返る(生声復帰を成功と言わない)
    await expect(controller.stopLive()).rejects.toThrow('restore failed')

    expect(controller.phaseNow()).toBe('idle')
    expect(sessions[0].closed).toBe(true)
    expect(onMessage).not.toHaveBeenCalledWith(expect.stringContaining('生声のみに戻しました'))
  })
})
