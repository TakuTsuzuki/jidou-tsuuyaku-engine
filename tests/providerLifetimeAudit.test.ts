import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pcm16ToWav } from '../src/shared/wav'

const fakes = vi.hoisted(() => ({
  speech: vi.fn(), spawn: vi.fn(), execFile: vi.fn(), open: vi.fn(),
  sockets: [] as Array<{ readyState: number; emit(event: string, ...args: unknown[]): boolean }>
}))
vi.mock('openai', () => ({
  default: class {
    audio = { speech: { create: fakes.speech } }
  }
}))
vi.mock('node:child_process', () => ({ spawn: fakes.spawn, execFile: fakes.execFile }))
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  return { default: class extends EventEmitter {
    static OPEN = 1
    static CLOSED = 3
    readyState = 0
    send = vi.fn()
    constructor() { super(); fakes.sockets.push(this) }
    close(): void { this.readyState = 3; this.emit('close') }
  } }
})
vi.mock('node:fs/promises', () => ({ open: fakes.open }))
vi.mock('node:fs', async (original) => ({
  ...await original<typeof import('node:fs')>(), mkdirSync: vi.fn()
}))
vi.mock('../src/main/credentials', () => ({ getOpenAiApiKey: () => 'synthetic-test-key' }))
vi.mock('../src/main/config', () => ({
  config: {
    tts: { openai: { model: 'fake', voice: 'fake' } },
    speak: { simul: { tts: { cartesia: { url: 'wss://synthetic.invalid', version: 'fake' } } } }
  }
}))

import { OpenAiStreamTts } from '../src/main/pipeline/tts/openaiStream'
import { CartesiaStreamTts } from '../src/main/pipeline/tts/cartesia'
import { TtsScheduler } from '../src/main/pipeline/simul/TtsScheduler'
import { ensureServer, stopAllServers, type WhisperPoolConfig } from '../src/main/pipeline/stt/serverPool'
import { MeetingRecorder } from '../src/main/pipeline/capture/recorder'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function speechResponse(sample: number) {
  const wav = pcm16ToWav(new Int16Array([sample, sample]), 24_000)
  return { arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) }
}

beforeEach(() => { vi.clearAllMocks(); fakes.sockets.length = 0 })
afterEach(() => { stopAllServers(); vi.unstubAllGlobals() })

describe('S16 / CORE-1: a flushed TTS stream still owns unfinished work', () => {
  it('keeps utterance audio in source order when the second synthesis is faster', async () => {
    const first = deferred<ReturnType<typeof speechResponse>>()
    const second = deferred<ReturnType<typeof speechResponse>>()
    fakes.speech.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const audio: number[] = []
    const scheduler = new TtsScheduler(
      new OpenAiStreamTts('synthetic-test-key'), { lang: 'zh' },
      { minChunkChars: 1, maxChunkWaitMs: 100 },
      { onAudio: (pcm) => audio.push(pcm.readInt16LE(0)), onDone: vi.fn(), onError: vi.fn() }
    )
    try {
      scheduler.push('First sentence.')
      scheduler.finalizeUtterance()
      scheduler.push('Second sentence.')
      scheduler.finalizeUtterance()
      second.resolve(speechResponse(200))
      await settle()
      first.resolve(speechResponse(100))
      await settle()
      expect(audio).toEqual([100, 200])
    } finally { scheduler.close() }
  })

  it('does not start another cloud synthesis after the session is closed', async () => {
    const first = deferred<ReturnType<typeof speechResponse>>()
    fakes.speech.mockReturnValueOnce(first.promise).mockResolvedValue(speechResponse(200))
    const scheduler = new TtsScheduler(
      new OpenAiStreamTts('synthetic-test-key'), { lang: 'zh' },
      { minChunkChars: 1, maxChunkWaitMs: 100 },
      { onAudio: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
    )
    scheduler.push('First sentence.')
    scheduler.push('Queued sentence.')
    scheduler.finalizeUtterance()
    scheduler.close()
    first.resolve(speechResponse(100))
    await settle()
    expect(fakes.speech).toHaveBeenCalledTimes(1)
    expect(fakes.speech.mock.calls[0][1].signal.aborted).toBe(true)
  })

  it('releases a Cartesia transport that closed before utterance finalization', () => {
    const onError = vi.fn()
    const scheduler = new TtsScheduler(
      new CartesiaStreamTts('synthetic-test-key'), { lang: 'zh' },
      { minChunkChars: 1, maxChunkWaitMs: 100 },
      { onAudio: vi.fn(), onDone: vi.fn(), onError }
    )
    try {
      scheduler.push('First sentence.')
      fakes.sockets[0].readyState = 3
      fakes.sockets[0].emit('close')
      scheduler.finalizeUtterance()
      scheduler.push('Next sentence.')
      expect(fakes.sockets).toHaveLength(2)
      expect(onError).toHaveBeenCalledTimes(1)
    } finally { scheduler.close() }
  })
})

describe('S1-9 / CORE-1: Whisper startup remains owned until ready or cancelled', () => {
  const cfg: WhisperPoolConfig = {
    serverBin: '/synthetic/whisper-server', modelPath: '/synthetic/model', threads: 1,
    ports: { remote: 18798, my: 18799 }, inferenceTimeoutMs: 100, allowPortTakeover: false
  }
  function child() {
    return Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(), exitCode: null, signalCode: null, kill: vi.fn(() => true)
    })
  }

  it('shares one startup for simultaneous requests on the same lane', async () => {
    const a = deferred<Response>()
    const b = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
      .mockResolvedValue(new Response('ready')))
    fakes.spawn.mockImplementation(child)
    const first = ensureServer(cfg, 'my')
    const second = ensureServer(cfg, 'my')
    a.reject(new Error('not listening'))
    b.reject(new Error('not listening'))
    await Promise.all([first, second])
    expect(fakes.spawn).toHaveBeenCalledTimes(1)
  })

  it('does not spawn from an old readiness probe after shutdown', async () => {
    const probe = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(probe.promise)
      .mockResolvedValue(new Response('ready')))
    fakes.spawn.mockImplementation(child)
    const starting = ensureServer(cfg, 'remote')
    stopAllServers()
    probe.reject(new Error('not listening'))
    await Promise.allSettled([starting])
    expect(fakes.spawn).not.toHaveBeenCalled()
  })
})

describe('S52-15: a broken recording remains stopped', () => {
  it('does not reopen a WAV from previously queued frames after a write failure', async () => {
    const writes: Buffer[] = []
    let opens = 0
    fakes.open.mockImplementation(async () => {
      const attempt = ++opens
      return {
        write: vi.fn(async (bytes: Buffer) => {
          if (attempt === 1 && bytes.byteLength === 4) throw new Error('synthetic disk full')
          writes.push(Buffer.from(bytes))
          return { bytesWritten: bytes.byteLength }
        }),
        close: vi.fn(async () => undefined)
      }
    })
    const onBroken = vi.fn()
    const recorder = new MeetingRecorder('/synthetic/recording', {
      maxTotalBytes: Infinity, chunkMs: 600_000, sampleRate: 16_000
    }, 'test', { onBroken })
    recorder.push(Buffer.alloc(4, 1))
    recorder.push(Buffer.alloc(4, 2))
    await recorder.stop()
    expect(onBroken).toHaveBeenCalledTimes(1)
    expect(writes.filter((bytes) => bytes.byteLength === 4)).toEqual([])
    expect(fakes.open).toHaveBeenCalledTimes(1)
  })
})
