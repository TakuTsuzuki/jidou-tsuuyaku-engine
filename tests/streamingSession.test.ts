import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttEvent } from '../src/main/pipeline/stt/SttProvider'

// whisperClientをモックし、推論の解決タイミングをテストが制御する
const inferCalls: Array<{
  wavBytes: number
  language: string
  resolve: (r: { text: string; lang?: string }) => void
}> = []
vi.mock('../src/main/pipeline/stt/whisperClient', () => ({
  inferWav: (_cfg: unknown, _ch: unknown, wav: Uint8Array, language: string) =>
    new Promise((resolve) => {
      inferCalls.push({ wavBytes: wav.byteLength, language, resolve })
    })
}))

import { StreamingWhisperSession, type StreamingSessionConfig } from '../src/main/pipeline/stt/streamingSession'

const SAMPLE_RATE = 16_000
const FRAME_SAMPLES = 800 // 50ms

const cfg: StreamingSessionConfig = {
  serverBin: '/dev/null',
  modelPath: '/dev/null',
  threads: 1,
  ports: { remote: 0, my: 0 },
  partialIntervalMs: 1_000_000, // タイマーpartialはこのテストでは使わない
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

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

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
})

describe('S1-10: StreamingWhisperSession(発話連結バグの根治)', () => {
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
