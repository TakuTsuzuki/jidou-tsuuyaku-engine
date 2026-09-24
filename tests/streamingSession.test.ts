import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttEvent, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

// whisperClientをモックし、推論の解決タイミングをテストが制御する
const inferCalls: Array<{
  wavBytes: number
  wav: Buffer
  language: string
  channel: unknown
  resolve: (r: { text: string; lang?: string }) => void
}> = []
let immediateInference = false
vi.mock('../experimental/whisper/whisperClient', () => ({
  inferWav: (_cfg: unknown, channel: unknown, wav: Uint8Array, language: string) =>
    new Promise((resolve) => {
      inferCalls.push({ wavBytes: wav.byteLength, wav: Buffer.from(wav), language, channel, resolve })
      if (immediateInference) resolve({ text: 'fixture', lang: language })
    })
}))

import { StreamingWhisperSession, type StreamingSessionConfig } from '../experimental/whisper/streamingSession'
import { InferenceScheduler } from '../experimental/whisper/scheduler'
import * as wavCodec from '../src/shared/wav'

const SAMPLE_RATE = 16_000
const FRAME_SAMPLES = 800 // 50ms

const cfg: StreamingSessionConfig = {
  serverBin: '/dev/null',
  modelPath: '/dev/null',
  threads: 1,
  ports: { remote: 0, my: 0 },
  inferenceTimeoutMs: 10_000,
  partialIntervalMs: 800,
  maxUtteranceSec: 25,
  minUtteranceSec: 0.1,
  partialWindowSec: 10,
  softSplitMinSec: 12,
  softSplitSilenceMs: 200,
  vad: {
    preRollMs: 100,
    hangoverMs: 200,
    enterFloorRatio: 3.0,
    exitFloorRatio: 1.5,
    absMinRms: 250,
    absMaxRms: 500,
    noiseFloorAlpha: 0.05,
    floorHoldMaxMs: 8000
  }
}

function frame(amplitude: number): Buffer {
  const samples = new Int16Array(FRAME_SAMPLES).fill(amplitude)
  return Buffer.from(samples.buffer.slice(0))
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

async function closeWithDispatch(session: StreamingWhisperSession): Promise<void> {
  const closing = session.close()
  await vi.advanceTimersByTimeAsync(0)
  await closing
}

function makeSession(): { session: StreamingWhisperSession; events: SttEvent[] } {
  const events: SttEvent[] = []
  const session = new StreamingWhisperSession(cfg, {
    language: 'auto',
    sampleRate: SAMPLE_RATE,
    channel: 'remote',
    onEvent: (e) => events.push(e),
    onError: () => {}
  })
  return { session, events }
}

async function speakUtterance(session: StreamingWhisperSession, voicedFrames: number): Promise<void> {
  for (let i = 0; i < voicedFrames; i++) session.sendAudio(frame(1000))
  for (let i = 0; i < 4; i++) session.sendAudio(frame(0)) // 200ms無音=hangoverでfinal
  await flush()
}

beforeEach(() => {
  inferCalls.length = 0
  immediateInference = false
})

it('両側Whisperでも片側の推論待ちが他方を止めず、両側とも保留速報を確定へ畳む', async () => {
  const sessions = (['remote', 'my'] as const).map((channel, index) =>
    new StreamingWhisperSession(cfg, {
      language: index === 0 ? 'vi' : 'id', channel, sampleRate: SAMPLE_RATE,
      onEvent: () => {}, onError: error => { throw error }
    }))
  for (const session of sessions) {
    for (let i = 0; i < 8; i++) session.sendAudio(frame(1000))
    await flush()
  }
  expect(inferCalls.map(call => [call.channel, call.language])).toEqual([
    ['remote', 'vi'], ['my', 'id']
  ])
  for (const session of sessions) {
    for (let i = 0; i < 40; i++) session.sendAudio(frame(1000))
  }
  const closing = sessions.map(session => session.close())
  immediateInference = true
  inferCalls[1].resolve({ text: 'my partial' })
  await flush()
  await closing[1]
  expect(inferCalls).toHaveLength(3)
  expect(inferCalls[2].channel).toBe('my')
  inferCalls[0].resolve({ text: 'remote partial' })
  await closing[0]
  expect(inferCalls).toHaveLength(4)
  expect(inferCalls[3].channel).toBe('remote')
  for (const call of inferCalls.slice(2)) expect(call.wavBytes).toBe(44 + 48 * FRAME_SAMPLES * 2)
})

describe('S1-10: inference dispatch stays outside audio ingestion', () => {
  it('capture内で大PCMを連結せず、破棄partialをコピーせず、final全量を所有して保持する', async () => {
    immediateInference = true
    const encode = vi.spyOn(wavCodec, 'pcm16ToWav')
    const set = vi.spyOn(Int16Array.prototype, 'set')
    // Vitest erases receiver types; this spy observes the Int16Array copies exercised below.
    const receivers = set.mock.contexts as Int16Array[]
    try {
      const { session, events } = makeSession()
      const pcm = frame(1000)
      const expected = Buffer.concat(Array.from({ length: 240 }, () => pcm))
      for (let i = 0; i < 240; i++) session.sendAudio(pcm) // 12 sec, many superseded partials
      const draining = session.flush() // same batch final supersedes the draft
      pcm.fill(0) // caller buffer may be reused after ingestion
      expect(encode).not.toHaveBeenCalled()
      expect(inferCalls).toHaveLength(0)
      expect(receivers.filter(target => target.length > FRAME_SAMPLES)).toHaveLength(0)
      await draining
      expect(inferCalls).toHaveLength(1)
      expect(inferCalls[0].wav.subarray(44)).toEqual(expected)
      expect(receivers.filter(target => target.length > FRAME_SAMPLES)).toHaveLength(240)
      expect(events.map(event => event.isFinal)).toEqual([true])
      await session.close()
    } finally {
      encode.mockRestore()
      set.mockRestore()
    }
  })
  it('遅延partialは投入時点の末尾窓だけを保持し、後続frameと入力再利用で変わらない', async () => {
    const { session } = makeSession()
    const inputs = Array.from({ length: 243 }, (_, i) => frame(1000 + i))
    const full = Buffer.concat(inputs)
    const tail = Buffer.concat(inputs.slice(42, 242)) // latest offer at 12.1 sec; 10 sec tail
    session.sendAudio(inputs[0])
    session.sendAudio(inputs[1])
    await flush() // hold the first inference, so newer partials remain queued
    expect(inferCalls).toHaveLength(1)
    for (const input of inputs.slice(2)) session.sendAudio(input)
    for (const input of inputs) input.fill(0)
    inferCalls[0].resolve({ text: 'first partial' })
    await flush()
    expect(inferCalls).toHaveLength(2)
    expect(inferCalls[1].wav.subarray(44)).toEqual(tail)
    inferCalls[1].resolve({ text: 'latest partial' })
    immediateInference = true
    await session.flush()
    expect(inferCalls).toHaveLength(3)
    expect(inferCalls[2].wav.subarray(44)).toEqual(full)
    await session.close()
  })
})

describe('S1-3/11: audio-clock partial cadence with final priority', () => {
  beforeEach(() => { vi.useFakeTimers(); immediateInference = true })
  afterEach(() => vi.useRealTimers())

  function audioSession(overrides: Partial<StreamingSessionConfig> = {}, language: SttSessionOptions['language'] = 'zh', channel: 'remote' | 'my' = 'remote') {
    const events: SttEvent[] = []
    const session = new StreamingWhisperSession({ ...cfg, minUtteranceSec: 0.4, partialIntervalMs: 800, ...overrides }, {
      language, sampleRate: SAMPLE_RATE, channel,
      onEvent: event => events.push(event), onError: () => {}
    })
    return { session, events }
  }
  function frames(session: StreamingWhisperSession, count: number, amplitude = 1000) {
    for (let index = 0; index < count; index++) session.sendAudio(frame(amplitude))
  }

  it.each((['ja', 'en', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'hi', 'id', 'vi', 'ar'] as const).flatMap(language =>
    (['remote', 'my'] as const).map(channel => ({ language, channel }))))(
    '$language/$channel: queues once at 400ms and never repeats without new audio', async ({ language, channel }) => {
    const { session } = audioSession({}, language, channel)
    frames(session, 7)
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(0)
    frames(session, 1)
    expect(inferCalls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(1)
    expect(inferCalls[0].wavBytes).toBe(44 + SAMPLE_RATE * 2 * 0.4)
    expect(inferCalls[0].language).toBe(language)
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(1)
    await closeWithDispatch(session)
  })

  it('waits for another 800ms of audio, independent of wall-clock stalls or bursts', async () => {
    const { session } = audioSession()
    frames(session, 8)
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(1)
    frames(session, 15)
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(1)
    frames(session, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(2)
    await closeWithDispatch(session)
  })

  it('starts the next utterance promptly after a forced final instead of inheriting its predecessor cadence', async () => {
    const { session, events } = audioSession({ maxUtteranceSec: 0.45 })
    frames(session, 8)
    await vi.advanceTimersByTimeAsync(0)
    frames(session, 1)
    await vi.advanceTimersByTimeAsync(0)
    frames(session, 8)
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map(event => event.isFinal)).toEqual([false, true, false])
    await closeWithDispatch(session)
  })

  it('prioritizes the full VAD final when its ending frame also reaches the next partial deadline', async () => {
    immediateInference = false
    const { session, events } = audioSession()
    frames(session, 20) // first partial at .4s; next deadline at 1.2s
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(1)
    frames(session, 4, 0) // VAD end at 1.2s must submit final, not a second partial
    inferCalls[0].resolve({ text: 'draft', lang: 'zh' })
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(2)
    expect(inferCalls[1].wavBytes).toBe(44 + 24 * FRAME_SAMPLES * 2)
    inferCalls[1].resolve({ text: 'complete', lang: 'zh' })
    await closeWithDispatch(session)
    expect(events.map(event => event.isFinal)).toEqual([false, true])
  })

  it('flush supersedes queued partial work and drains the entire utterance', async () => {
    immediateInference = false
    const { session, events } = audioSession()
    frames(session, 40)
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(1)
    const draining = session.flush()
    inferCalls[0].resolve({ text: 'draft' })
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(2)
    expect(inferCalls[1].wavBytes).toBe(44 + 40 * FRAME_SAMPLES * 2)
    inferCalls[1].resolve({ text: 'complete' })
    await draining
    expect(events.map(event => event.isFinal)).toEqual([false, true])
    await closeWithDispatch(session)
  })

  it('keeps partial input bounded at ten seconds while final retains the complete twelve seconds', async () => {
    const { session } = audioSession()
    frames(session, 8)
    await vi.advanceTimersByTimeAsync(0)
    for (let batch = 0; batch < 14; batch++) {
      frames(session, 16)
      await vi.advanceTimersByTimeAsync(0)
    }
    frames(session, 8)
    expect(inferCalls.length).toBeGreaterThan(1)
    expect(Math.max(...inferCalls.map(call => call.wavBytes))).toBe(44 + SAMPLE_RATE * 2 * 10)
    await closeWithDispatch(session)
    expect(inferCalls.at(-1)!.wavBytes).toBe(44 + SAMPLE_RATE * 2 * 12)
  })
})

describe('S1-11: partial requires newly received audio', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    immediateInference = true
  })
  afterEach(() => vi.useRealTimers())

  function timedSession(channel: 'remote' | 'my' = 'remote', overrides: Partial<StreamingSessionConfig> = {}) {
    const events: SttEvent[] = []
    const session = new StreamingWhisperSession({ ...cfg, ...overrides }, {
      language: 'zh', sampleRate: SAMPLE_RATE, channel,
      onEvent: (event) => events.push(event), onError: () => {}
    })
    return { session, events }
  }

  it.each(['remote', 'my'] as const)('%s does not decode unchanged input again when capture stalls', async (channel) => {
    const { session, events } = timedSession(channel)
    for (let i = 0; i < 10; i++) session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(1)
    expect(events.map((event) => event.isFinal)).toEqual([false])
    // Stopping still finalizes the same audio, even when its partial was already decoded.
    await closeWithDispatch(session)
    expect(inferCalls).toHaveLength(2)
    expect(inferCalls[1].wavBytes).toBe(44 + 10 * FRAME_SAMPLES * 2)
    expect(events.map((event) => event.isFinal)).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(2)
  })

  it.each([1000, 1200])('resumes partials for new audio at amplitude %i after the rolling window fills', async (amplitude) => {
    const { session } = timedSession('remote', { minUtteranceSec: 0.2, partialWindowSec: 0.2 })
    for (let i = 0; i < 4; i++) session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(400)
    for (let i = 0; i < 16; i++) session.sendAudio(frame(amplitude))
    await vi.advanceTimersByTimeAsync(400)
    expect(inferCalls).toHaveLength(2)
    expect(inferCalls[1].wavBytes).toBe(inferCalls[0].wavBytes)
    expect(inferCalls[1].wav.equals(inferCalls[0].wav)).toBe(amplitude === 1000)
    await vi.advanceTimersByTimeAsync(2000)
    expect(inferCalls).toHaveLength(2)
    await closeWithDispatch(session)
  })

  it('does not consume a partial opportunity before the minimum voiced length is met', async () => {
    const { session } = timedSession()
    session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(400)
    expect(inferCalls).toHaveLength(0)
    session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(400)
    expect(inferCalls).toHaveLength(1)
    await closeWithDispatch(session)
  })

  it('starts a new utterance at the same size as the preceding one after a forced split', async () => {
    const { session, events } = timedSession('remote', { maxUtteranceSec: 0.2 })
    for (let i = 0; i < 2; i++) session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(400)
    for (let i = 0; i < 2; i++) session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 2; i++) session.sendAudio(frame(1200))
    await vi.advanceTimersByTimeAsync(400)
    expect(events.map((event) => event.isFinal)).toEqual([false, true, false])
    expect(inferCalls[2].wavBytes).toBe(inferCalls[0].wavBytes)
    await closeWithDispatch(session)
    expect(events.map((event) => event.isFinal)).toEqual([false, true, false, true])
  })

  it('does not queue an identical second partial while inference is pending', async () => {
    immediateInference = false
    const { session } = timedSession()
    for (let i = 0; i < 10; i++) session.sendAudio(frame(1000))
    await vi.advanceTimersByTimeAsync(4000)
    expect(inferCalls).toHaveLength(1)
    inferCalls[0].resolve({ text: 'partial' })
    await vi.advanceTimersByTimeAsync(0)
    expect(inferCalls).toHaveLength(1)
    immediateInference = true
    await closeWithDispatch(session)
    expect(inferCalls).toHaveLength(2)
  })
})

describe('S1-10: StreamingWhisperSession(発話連結バグの根治)', () => {
  // These cases isolate immutable final buffers. Real partial/final contention is covered above.
  beforeEach(() => vi.spyOn(InferenceScheduler.prototype, 'offerPartial').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())
  it('推論応答の遅延中に確定した2発話は、連結されず各自の時刻で別finalになる', async () => {
    const { session, events } = makeSession()

    await speakUtterance(session, 6) // 発話1(300ms有声)→final job投入、推論は未解決のまま
    expect(inferCalls).toHaveLength(1)
    const firstWavBytes = inferCalls[0].wavBytes

    await speakUtterance(session, 6) // 推論ビジー中に発話2が確定(旧実装はここで連結)
    inferCalls[0].resolve({ text: 'first utterance', lang: 'en' })
    await flush()
    expect(inferCalls).toHaveLength(2)
    // 発話2のWAVが発話1と同サイズ=バッファが連結されていない証拠
    expect(inferCalls[1].wavBytes).toBe(firstWavBytes)
    inferCalls[1].resolve({ text: 'second utterance', lang: 'en' })
    await flush()

    const finals = events.filter((e) => e.isFinal)
    expect(finals.map((e) => e.text)).toEqual(['first utterance', 'second utterance'])
    expect(finals.map((e) => e.utteranceId)).toEqual(['u0', 'u1'])
    // 各finalが自分の発話の時刻範囲を保持している(startMs上書き破壊がない)
    expect(finals[1].startMs).toBeGreaterThan(finals[0].endMs! - 300)
    expect(finals[0].startMs).toBeLessThan(finals[1].startMs)
    await session.close()
  })

  it('プリロール: 発話開始前の音声が発話バッファへ遡って含まれ、startMsも遡る', async () => {
    const { session } = makeSession()
    // 無音2フレーム(プリロール100ms=2フレームぶん保持)→発話4フレーム→無音
    session.sendAudio(frame(0))
    session.sendAudio(frame(0))
    await speakUtterance(session, 4)
    expect(inferCalls).toHaveLength(1)
    // WAV = プリロール2フレーム+有声4フレーム+無音4フレーム = 10フレーム
    const headerBytes = 44
    expect(inferCalls[0].wavBytes - headerBytes).toBe(10 * FRAME_SAMPLES * 2)
    inferCalls[0].resolve({ text: 'with preroll' })
    await session.close()
  })

  it('minUtteranceSec未満の短い発話は推論せず破棄し、次の発話を汚さない', async () => {
    const { session, events } = makeSession()
    await speakUtterance(session, 1) // 50ms有声 < 100ms
    expect(inferCalls).toHaveLength(0)
    await speakUtterance(session, 6)
    expect(inferCalls).toHaveLength(1)
    inferCalls[0].resolve({ text: 'ok' })
    await flush()
    expect(events.filter((e) => e.isFinal)).toHaveLength(1)
    await session.close()
  })

  it('noise finalはIDを消費しない(孤児partialを次のfinalが同一IDで置換できる)', async () => {
    const { session, events } = makeSession()
    await speakUtterance(session, 6)
    inferCalls[0].resolve({ text: '[BLANK_AUDIO]' })
    await flush()
    await speakUtterance(session, 6)
    inferCalls[1].resolve({ text: 'real text' })
    await flush()
    const finals = events.filter((e) => e.isFinal)
    expect(finals).toHaveLength(1)
    expect(finals[0].utteranceId).toBe('u0')
    await session.close()
  })
})
