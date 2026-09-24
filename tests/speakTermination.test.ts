/**
 * CORE-3 / R10 / R25-4 / S6-8: 話す経路の終端(監査 2026-09-24、Astra S-A2〜S-A5)。
 * - 停止境界(Local 化・会議終了)は既定入力の復元失敗を呼び出し元へ返す(Local を偽装しない)
 * - 重複した復元要求は合流させ、後の要求が先の要求の結果を「superseded」で潰さない
 * - 古い開始要求の後始末が、新しい開始(同時通訳 ON)の経路を取り消さない
 * - 同時通訳のマイク取り込みを失ったら(再起動の枯渇)live を残さず、経路喪失と同じ停止へ合流する
 * - 再生の準備中(書き込み診断の待ち)に届いた終了要求で、受け取り済みの訳音声を捨てない
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  probeAppleSpeechReadiness: vi.fn(async () => 'installed'),
  AppleSpeechStt: (await import('./helpers/localWhisperMock')).AppleSpeechStt
}))
vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/tts', () => import('./helpers/ttsMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { audioStatus, resetAudioSetupMock } from './helpers/audioSetupMock'
import { routeOff, routeOn, resetRouteMock } from './helpers/routeMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock, sessions } from './helpers/realtimeMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { resetTtsMock } from './helpers/ttsMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { lastVoiceAgentOptions, resetVoiceAgentMock, voiceAgentStarts } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'
import { toPublicStatusNotice } from '../src/main/publicStatusNotice'
import { operationalNoticeText } from '../src/shared/uiMessages'
import { SpeakPlayback } from '../src/main/speak/playback'
import type { NinjaMicWriterDiagnosticsV1 } from '../src/main/audio/NinjaMicWriterDiagnostics'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

beforeEach(() => {
  resetAudioSetupMock()
  resetRouteMock()
  resetLlmMock(null)
  resetRealtimeMock()
  resetTranslatorMock()
  resetTtsMock()
  resetSettingsMock()
  resetVoiceAgentMock()
})

afterEach(() => {
  cleanupSpeakControllers()
  delete process.env.OPENAI_API_KEY
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('S-A2/R25-4: 停止境界は既定入力の復元失敗を返す(Local を偽装しない)', () => {
  it('stopForLocalMode: 復元できなければ reject し、呼び出し元(Boost OFF)は Local を公開しない', async () => {
    const { controller } = makeSpeakController()
    routeOff.mockRejectedValueOnce(new Error('restore failed'))
    await expect(controller.stopForLocalMode()).rejects.toThrow()
  })

  it('stopForMeetingEnd: 会議終了・新しいノートは復元失敗で止めず、経路の異常は利用者へ知らせる', async () => {
    const { controller, onMessage } = makeSpeakController()
    routeOff.mockRejectedValueOnce(new Error('restore failed'))
    await expect(controller.stopForMeetingEnd()).resolves.toBeUndefined()
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('通訳の音声経路'))
  })

  it('復元できたなら従来どおり resolve する', async () => {
    const { controller } = makeSpeakController()
    await expect(controller.stopForLocalMode()).resolves.toBeUndefined()
    await expect(controller.stopForMeetingEnd()).resolves.toBeUndefined()
  })
})

describe('S-A2: 重複した復元要求は合流させる', () => {
  it('保留中の復元要求に重ねた要求は合流し、成功が superseded で潰れない(同時通訳 OFF)', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onMessage } = makeSpeakController()
    expect(await controller.startLive()).toBe(true)
    routeOff.mockClear()
    const firstOff = deferred<void>()
    routeOff.mockImplementationOnce(() => firstOff.promise)

    const stopping = controller.stopLive()
    // OFF が決着する前に、別経路(アプリ終了時の経路解放など)が重ねて復元を要求する
    const concurrent = controller.releaseAudioRoute()
    await Promise.resolve()
    expect(routeOff).toHaveBeenCalledTimes(1)
    firstOff.resolve()

    await expect(stopping).resolves.toBeUndefined()
    await expect(concurrent).resolves.toBeUndefined()
    expect(controller.phaseNow()).toBe('idle')
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('生声のみに戻しました'))
  })
})

describe('S-A5/S8-13: 古い開始要求の後始末が、新しい開始の経路を取り消さない', () => {
  it('逐次通訳の開始が経路待ちの間に同時通訳を ON にしても、旧開始の後始末は OFF を出さず live が成立する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()
    const firstOn = deferred<{ ok: boolean; realMicName: string | null }>()
    routeOn.mockImplementationOnce(() => firstOn.promise)

    controller.onHotkeyTap() // 逐次通訳 A: 経路 ON(A) の結果待ち
    await vi.waitFor(() => expect(routeOn).toHaveBeenCalledTimes(1))
    routeOff.mockClear()

    const started = await controller.startLive() // 同時通訳 B: ON(B) が ON(A) を追い越す
    firstOn.resolve({ ok: true, realMicName: 'Built-in Mic' }) // A の結果は後から届く
    await Promise.resolve()

    expect(started).toBe(true)
    expect(controller.phaseNow()).toBe('live')
    expect(routeOff).not.toHaveBeenCalled()
  })
})

describe('S-A3/R10/AP-114: 同時通訳のマイク取り込みを失ったら live を残さない', () => {
  it('取り込みの再起動が枯渇したら、live を止めて既定入力を復元し、意図の所有者へ知らせる', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()
    const lost = vi.fn()
    controller.setLiveLostListener((reason) => {
      lost(reason)
      void controller.stopLive({ quiet: true })
    })
    expect(await controller.startLive()).toBe(true)
    routeOff.mockClear()

    lastVoiceAgentOptions()?.onInputLost?.('audio-feed restart budget exhausted')
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))

    expect(lost).toHaveBeenCalledWith('live-input-lost')
    expect(sessions.at(-1)?.closed).toBe(true)
    expect(routeOff).toHaveBeenCalled()
  })

  it('未配線(単体)でも live を止める', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller } = makeSpeakController()
    expect(await controller.startLive()).toBe(true)

    lastVoiceAgentOptions()?.onInputLost?.('audio-feed restart budget exhausted')
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
  })
})

describe('S-A4/R7/S33-4b: 再生の準備中に届いた終了要求で、受け取り済みの訳音声を捨てない', () => {
  it('書き込み診断の待ち中に graceful end が来ても、PCM を全部書いてから終端する', async () => {
    const diagnostics = deferred<NinjaMicWriterDiagnosticsV1>()
    const written: Buffer[] = []
    let ended = false
    const onStreamDrained = vi.fn()
    const terminal: string[] = []
    let handlers: { onDrained(info: { playedFrames: number }): void } | null = null
    const playback = new SpeakPlayback({
      createPlayer: (_session, _options, h) => {
        handlers = h
        let running = false
        return {
          start() { running = true },
          write(frame: ArrayBuffer | Buffer) {
            written.push(Buffer.from(frame as ArrayBuffer))
            return { kind: 'admitted' as const, backpressured: false }
          },
          end() { ended = true },
          abort() { running = false },
          isRunning: () => running
        }
      },
      deviceStatus: async () => ({ devices: [{ name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }], defaultInput: 'mic' }),
      virtualMicCandidates: ['NinjaMic 16ch'],
      onPosition: () => undefined,
      onStreamDrained,
      onTtsDone: () => undefined,
      writerDiagnostics: () => diagnostics.promise,
      onTerminalFact: (fact) => terminal.push(fact.kind),
      onMessage: () => undefined,
      retryMs: 5
    })

    const pcm = new Int16Array(480).fill(1000).buffer as ArrayBuffer
    expect(playback.pushStreamChunk(pcm).accepted).toBe(true)
    // sink 解決(deviceStatus)が終わり、書き込み診断の待ちに入るまで進める
    for (let i = 0; i < 5; i++) await Promise.resolve()
    playback.endStream(false) // 確定・言語切替の graceful end
    expect(terminal).not.toContain('undelivered')
    // 診断の中身は完了事実の判定にだけ使う(ここでは準備待ちの長さだけが問題)
    diagnostics.resolve({ abiVersion: 1, byteSize: 32, phase: 'Vacant', ownerClientId: 0, ownerGeneration: 0, ownerProcessId: 0, committedFrameCounter: 0n })
    await vi.waitFor(() => expect(written).toHaveLength(1))
    expect(ended).toBe(true)
    expect(onStreamDrained).not.toHaveBeenCalled() // 排水完了前は通知しない
    handlers!.onDrained({ playedFrames: 480 })
    await vi.waitFor(() => expect(onStreamDrained).toHaveBeenCalledOnce())
    expect(terminal).not.toContain('undelivered')
  })
})

describe('G-2: 1発話・1異常ごとに戻すべき状態を持ち越さない', () => {
  it('長押しの発話が終わった後、タップで始めた録音は無関係な「離す」操作で確定しない', async () => {
    const { controller } = makeSpeakController()
    controller.onPointerHoldStart()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    controller.onPointerHoldEnd()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'), { timeout: 5_000 })

    controller.onHotkeyTap() // タップ(トグル)で録音開始
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    controller.onPointerHoldEnd() // 押していない通訳ボタンの pointerup
    expect(controller.phaseNow()).toBe('recording')
  }, 10_000)

  it('経路の異常は、いったん復旧した後に同じ理由で再発したらもう一度知らせる', async () => {
    const { controller, onMessage } = makeSpeakController()
    void controller
    const { publishRouteView } = await import('./helpers/routeMock')
    publishRouteView({ kind: 'fault', reason: 'external_drift' })
    publishRouteView({ kind: 'idle', inputUID: 'built-in' })
    publishRouteView({ kind: 'fault', reason: 'external_drift' })
    expect(onMessage.mock.calls.filter(([m]) => String(m).includes('通訳の音声経路'))).toHaveLength(2)
  })
})

describe('D-9/S7-18: 同時通訳のマイク解決は、取り込み側が除外したデバイスを選ばない', () => {
  it('既定入力がデジタル無音で除外済みのマイクなら、同時通訳は別の実マイクを直接取り込む', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    audioStatus.mockImplementation(async () => ({
      defaultInput: 'dead',
      defaultOutput: 'speaker',
      devices: [
        { uid: 'dead', name: 'USB Headset', inputs: 1, outputs: 0 },
        { uid: 'mic', name: 'Built-in Mic', inputs: 1, outputs: 0 },
        { uid: 'vmic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
      ]
    }))
    const { controller } = makeSpeakController()
    controller.setCaptureHints(() => ({ deadNames: ['USB Headset'], realMicLabel: null }))

    expect(await controller.startLive()).toBe(true)
    expect(voiceAgentStarts).toHaveBeenCalledWith('Built-in Mic', expect.anything())
  })
})

describe('S-A6/R7(2026-09-10 OWNER承認): Boost の逐次通訳でも拒否応答は自動送話しない', () => {
  it('確定までに届いた訳が拒否文なら、保留していた訳音声を送らず、原文と失敗を残して idle へ戻る', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onSpoken, playbackPlayers } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sessions).toHaveLength(1))
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'inputTranscript', delta: '予算を確認します。' })
    sessions[0].emit({ kind: 'outputTranscript', delta: 'I cannot assist with this request.' })
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(960) }) // 録音中は保留される

    controller.onHotkeyTap() // 確定
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'), { timeout: 8_000 })

    expect(playbackPlayers.flatMap((player) => player.written)).toHaveLength(0)
    const recorded = onSpoken.mock.calls.at(-1)
    expect(recorded?.[1]).toBe('予算を確認します。')
    expect(recorded?.[5]).toMatchObject({ kind: 'failed' })
  }, 12_000)
})

describe('C3/S66-2(監査 2026-09-24): Realtime の逐次通訳が失敗・空応答で終わっても、原文と理由を残して自動送話しない', () => {
  it('録音中の error は原文を捨てず、再試行できる失敗(adapter-failed)として記録する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onSpoken, playbackPlayers } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sessions).toHaveLength(1))
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'inputTranscript', delta: '原文を残す' })
    sessions[0].emit({ kind: 'error', message: 'socket hang up' })

    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } })
    expect(playbackPlayers.flatMap((player) => player.written)).toHaveLength(0)
    const recorded = onSpoken.mock.calls.at(-1)
    expect(recorded?.slice(1, 3)).toEqual(['原文を残す', ''])
    expect(recorded?.[5]).toEqual({ kind: 'failed', retryable: true, reason: 'adapter-failed' })
  })

  it('原文も訳音声も無い error は記録を作らない(声になっていない)', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onSpoken } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sessions).toHaveLength(1))
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'error', message: 'socket hang up' })
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'))
    expect(onSpoken).not.toHaveBeenCalled()
  })

  it('訳が空のまま確定したら、原文を訳の欄へ入れず、失敗(invalid-output)として記録する', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onSpoken, onMessage, playbackPlayers } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(sessions).toHaveLength(1))
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sessions[0].emit({ kind: 'inputTranscript', delta: '訳が返らない発話' })

    controller.onHotkeyTap() // 確定
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('idle'), { timeout: 8_000 })

    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } })
    expect(playbackPlayers.flatMap((player) => player.written)).toHaveLength(0)
    const recorded = onSpoken.mock.calls.at(-1)
    expect(recorded?.slice(1, 3)).toEqual(['訳が返らない発話', ''])
    expect(recorded?.[5]).toEqual({ kind: 'failed', retryable: true, reason: 'invalid-output' })
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('送話しませんでした'))
  }, 12_000)
})

describe('Astra V1/S4-6: 全文確定前の送出失敗を最終ログへ引き継ぐ', () => {
  it.each(['backpressure', 'no-route'] as const)('%s: 音声→失敗→全文確定→再生決着の順でも注記と理由を保持する', async (reason) => {
    vi.useFakeTimers()
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onSpoken, playbackPlayers } = makeSpeakController({
      playbackDeviceStatus: reason === 'no-route'
        ? async () => ({ devices: [], defaultInput: 'mic' }) : undefined
    })
    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('recording')
    sessions[0].emit({ kind: 'inputTranscript', delta: '原文を残す' })
    sessions[0].emit({ kind: 'outputTranscript', delta: 'Translated.' })
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(48_000) })
    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    if (reason === 'backpressure') {
      playbackPlayers[0].write = () => ({ kind: 'backpressure' })
      // 最大逐次録音尺の1.5倍を超える。全文確定はまだ来ていない。
      sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(48_000 * 181) })
    }
    expect(onSpoken).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_650)
    if (reason === 'backpressure') playbackPlayers[0].handlers.onDrained({ playedFrames: 24_000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.phaseNow()).toBe('idle')
    const recorded = onSpoken.mock.calls.at(-1)
    expect(recorded?.[2]).toBe(`Translated.${reason === 'backpressure' ? '(⚠一部未送出)' : '(⚠未送出)'}`)
    expect(recorded?.[4]).toMatchObject({ kind: 'undelivered', reason })
    expect(recorded?.[0]).toBe(onSpoken.mock.calls[0][0])
  })
})

describe('Astra V3/S66-2: 訳音声だけ先着したerrorでも原文を失わない', () => {
  it.each(['pending', 'playing'] as const)('%s: 出力transcript無しでも再試行元はちょうど1件', async (sink) => {
    vi.useFakeTimers()
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const device = deferred<{ devices: Array<{ name: string; inputs: number; outputs: number }>; defaultInput: string }>()
    const { controller, onSpoken, onMessage, playbackPlayers } = makeSpeakController({
      playbackDeviceStatus: sink === 'pending' ? () => device.promise : undefined
    })
    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    sessions[0].emit({ kind: 'inputTranscript', delta: '音声が先に届いた原文' })
    controller.onHotkeyTap()
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(48_000) })
    await vi.advanceTimersByTimeAsync(0)
    if (sink === 'playing') expect(playbackPlayers[0].written).toHaveLength(1)
    else expect(playbackPlayers).toHaveLength(0)
    sessions[0].emit({ kind: 'error', message: 'socket hang up' })
    sessions[0].emit({ kind: 'error', message: 'duplicate' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(controller.phaseNow()).toBe('idle')
    expect(onSpoken).toHaveBeenCalledTimes(1)
    expect(onSpoken.mock.calls[0].slice(1, 3)).toEqual(['音声が先に届いた原文', ''])
    expect(onSpoken.mock.calls[0][5]).toEqual({ kind: 'failed', retryable: true, reason: 'adapter-failed' })
    expect(onMessage.mock.calls.flat().join(' ')).not.toContain('送話しませんでした')
    device.resolve({ devices: [], defaultInput: 'mic' })
    await vi.advanceTimersByTimeAsync(0)
  })
})

describe('Astra V4/S14-2: liveの受領数で再生停滞を隠さない', () => {
  it.each([false, true])('受信継続中の実再生進捗=%sを観測し、停止時だけ上限前に通知・再確立する', async (progress) => {
    vi.useFakeTimers()
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, playbackPlayers, onMessage } = makeSpeakController()
    await controller.startLive()
    expect(controller.phaseNow()).toBe('live')
    sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(48_000) })
    await vi.advanceTimersByTimeAsync(0)
    const player = playbackPlayers[0]
    player.write = () => ({ kind: 'backpressure' })
    for (let second = 1; second <= 10; second++) {
      sessions[0].emit({ kind: 'audio', pcm: Buffer.alloc(48_000) })
      if (progress) player.handlers.onPosition({ playedFrames: second * 24_000, playing: true, underruns: 0, rebuffers: 0 })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(controller.flowCounters().rtAudioBytes).toBe(11 * 48_000)
    if (progress) {
      expect(player.aborted).toBe(false)
      expect(onMessage).not.toHaveBeenCalledWith(expect.stringContaining('再生経路が詰まっています'))
    } else {
      expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('再生経路が詰まっています'))
      expect(player.aborted).toBe(true)
      expect(playbackPlayers).toHaveLength(2)
      expect(playbackPlayers[1].written.length).toBeGreaterThan(0)
    }
  })
})

describe('Astra V5: 復元待ち・復元失敗を生声の復元成功と通知しない', () => {
  it('入力喪失通知は復元promiseの保留中もreject後も成功を断定しない', async () => {
    process.env.OPENAI_API_KEY = 'test-key'
    resetLlmMock({ local: false })
    const { controller, onMessage } = makeSpeakController()
    expect(await controller.startLive()).toBe(true)
    let rejectRestore!: (error: Error) => void
    routeOff.mockImplementation(() => new Promise<void>((_, reject) => { rejectRestore = reject }))
    onMessage.mockClear()
    lastVoiceAgentOptions()?.onInputLost?.('input lost')
    await vi.waitFor(() => expect(routeOff).toHaveBeenCalled())
    const notices = () => onMessage.mock.calls.map(([raw]) => {
      const notice = toPublicStatusNotice(raw)
      return notice ? operationalNoticeText(notice.messageId, 'ja') : raw
    })
    expect(notices().join(' ')).toContain('マイク取り込みを再開できない')
    expect(notices().join(' ')).not.toContain('生声が相手に届いています')
    expect(onMessage.mock.calls.flat().join(' ')).not.toContain('生声が相手に届いています')
    rejectRestore(new Error('restore failed'))
    await vi.waitFor(() => expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('同時通訳の停止に失敗')))
    expect(notices().join(' ')).not.toContain('生声が相手に届いています')
    expect(notices().join(' ')).not.toContain('生声に戻しました')
  })
})
