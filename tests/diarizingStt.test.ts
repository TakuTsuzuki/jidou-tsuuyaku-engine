import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

const embedMock = vi.hoisted(() => ({
  /** 呼び出しごとの解決を外から制御する(順序保証テスト用) */
  pending: [] as Array<{ resolve: (v: number[] | null) => void; reject: (e: Error) => void }>,
  behavior: 'manual' as 'manual' | 'throw'
}))

vi.mock('../src/main/pipeline/diarize/embedClient', () => ({
  EmbedClient: class {
    async start(): Promise<void> {}
    embed(): Promise<number[] | null> {
      if (embedMock.behavior === 'throw') return Promise.reject(new Error('helper crashed'))
      return new Promise((resolve, reject) => embedMock.pending.push({ resolve, reject }))
    }
    close(): void {}
  }
}))

import { DiarizingStt, type DiarizingSttOptions } from '../src/main/pipeline/diarize/DiarizingStt'

const OPTS: DiarizingSttOptions = {
  modelPath: '/nonexistent.onnx',
  helper: '/nonexistent.cjs',
  ringSec: 15,
  marginMs: 0,
  minVoicedMs: 100,
  similarThreshold: 0.55,
  margin: 0.1,
  emaAlpha: 0.2,
  embedTimeoutMs: 800,
  voicedFrameRms: 500,
  minWindowRms: 250,
  maxClippingRatio: 0.5
}

/** 有声判定(RMS>500)を満たす一定振幅のPCM16(16kHz) */
function loudPcm(ms: number): Buffer {
  const samples = new Int16Array((16_000 * ms) / 1000)
  samples.fill(5_000)
  return Buffer.from(samples.buffer)
}

function finalEvent(id: string, startMs: number, endMs: number): SttEvent {
  return { utteranceId: id, text: `text-${id}`, isFinal: true, startMs, endMs }
}

class FakeInnerStt implements SttProvider {
  readonly name = 'fake-inner'
  opts!: SttSessionOptions

  constructor(private readonly lowLatencyFinals = false) {}

  async start(opts: SttSessionOptions): Promise<SttSession> {
    this.opts = opts
    return {
      capabilities: this.lowLatencyFinals ? {
        supportsAutoLanguage: false,
        ownsEndpointing: true,
        emitsVolatile: true,
        emitsAudioRange: true,
        requiresInstalledAsset: true,
        volatileTranslation: 'final-only',
        lowLatencyFinals: true
      } : undefined,
      sendAudio: () => {},
      close: async () => {}
    }
  }
}

async function flushQueue(): Promise<void> {
  // finalQueueのPromiseチェーンを消化する
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('S10-2: DiarizingStt(final順序保証とS?フォールバック)', () => {
  beforeEach(() => {
    embedMock.pending.length = 0
    embedMock.behavior = 'manual'
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('先のfinalの埋め込みが遅くても、finalは入力順で出力される', async () => {
    const inner = new FakeInnerStt()
    const wrapper = new DiarizingStt(inner, OPTS)
    const events: SttEvent[] = []
    const session = await wrapper.start({
      language: 'auto',
      sampleRate: 16_000,
      onEvent: (e) => events.push(e),
      onError: () => {}
    })

    session.sendAudio(loudPcm(2_000)) // リングへ2秒分の有声音声
    inner.opts.onEvent(finalEvent('u0', 0, 900))
    inner.opts.onEvent(finalEvent('u1', 1_000, 1_900))
    await flushQueue()

    // u0の埋め込みが未解決の間、u1はqueueで待つ(先に解決しても追い越さない)
    expect(embedMock.pending).toHaveLength(1)
    embedMock.pending[0].resolve([1, 0, 0])
    await flushQueue()
    expect(embedMock.pending).toHaveLength(2)
    embedMock.pending[1].resolve([1, 0, 0])
    await flushQueue()

    expect(events.map((e) => e.utteranceId)).toEqual(['u0', 'u1'])
    expect(events[0].speaker).toBe('S1')
    expect(events[1].speaker).toBe('S1') // 同一埋め込み → 同一話者
    await session.close()
  })

  it('helperの例外でもfinalを落とさずS?で継続する', async () => {
    embedMock.behavior = 'throw'
    const inner = new FakeInnerStt()
    const wrapper = new DiarizingStt(inner, OPTS)
    const events: SttEvent[] = []
    const session = await wrapper.start({
      language: 'auto',
      sampleRate: 16_000,
      onEvent: (e) => events.push(e),
      onError: () => {}
    })

    session.sendAudio(loudPcm(1_000))
    inner.opts.onEvent(finalEvent('u0', 0, 900))
    await flushQueue()

    expect(events).toHaveLength(1)
    expect(events[0].speaker).toBe('S?')
    expect(events[0].text).toBe('text-u0')

    // 後続finalのqueueが固着していないことも確認する
    inner.opts.onEvent(finalEvent('u1', 0, 900))
    await flushQueue()
    expect(events).toHaveLength(2)
    await session.close()
  })

  it('partialは未確定話者S?で即時素通しする', async () => {
    const inner = new FakeInnerStt()
    const wrapper = new DiarizingStt(inner, OPTS)
    const events: SttEvent[] = []
    const session = await wrapper.start({
      language: 'auto',
      sampleRate: 16_000,
      onEvent: (e) => events.push(e),
      onError: () => {}
    })

    inner.opts.onEvent({ utteranceId: 'u0', text: 'partial', isFinal: false, startMs: 0, speaker: 'S9' })
    expect(events).toHaveLength(1)
    expect(events[0].speaker).toBe('S?')
    await session.close()
  })

  it('Apple低遅延finalは話者埋め込みを待たず即時通しする', async () => {
    const inner = new FakeInnerStt(true)
    const wrapper = new DiarizingStt(inner, OPTS)
    const events: SttEvent[] = []
    const session = await wrapper.start({
      language: 'ja',
      sampleRate: 16_000,
      onEvent: (event) => events.push(event),
      onError: () => {}
    })

    session.sendAudio(loudPcm(1_000))
    inner.opts.onEvent(finalEvent('u0', 0, 900))

    expect(events).toHaveLength(1)
    expect(events[0].speaker).toBe('S?')
    expect(embedMock.pending).toHaveLength(0)
    expect(session.capabilities?.lowLatencyFinals).toBe(true)
    await session.close()
  })
})
