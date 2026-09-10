import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ sockets: [] as Array<{ emit(event: string, ...args: unknown[]): boolean }> }))
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events')
  return { default: class extends EventEmitter {
    static OPEN = 1
    static CLOSED = 3
    readyState = 1
    send = vi.fn()
    constructor() { super(); state.sockets.push(this) }
    close(): void { this.readyState = 3; this.emit('close') }
  } }
})
vi.mock('../src/main/config', () => ({ config: { speak: { simul: { tts: { cartesia: {
  url: 'wss://synthetic.invalid', version: 'fake', model: 'fake', voiceId: 'fake'
} } } } } }))
import { CartesiaStreamTts } from '../src/main/pipeline/tts/cartesia'
import { TtsScheduler } from '../src/main/pipeline/simul/TtsScheduler'

beforeEach(() => { state.sockets.length = 0 })

it.each([false, true])('S16 releases a Cartesia protocol error once (already flushed: %s)', alreadyFlushed => {
  const onError = vi.fn()
  const onAudio = vi.fn()
  const scheduler = new TtsScheduler(
    new CartesiaStreamTts('synthetic-test-key'), { lang: 'zh' },
    { minChunkChars: 1, maxChunkWaitMs: 100 },
    { onAudio, onDone: vi.fn(), onError }
  )
  try {
    scheduler.push('First sentence.')
    state.sockets[0].emit('open')
    if (alreadyFlushed) scheduler.finalizeUtterance()
    state.sockets[0].emit('message', JSON.stringify({ type: 'error', error: 'synthetic rejected context' }))
    state.sockets[0].emit('message', JSON.stringify({ type: 'chunk', data: Buffer.alloc(4).toString('base64') }))
    expect(onAudio).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
    if (!alreadyFlushed) scheduler.finalizeUtterance()
    scheduler.push('Next sentence.')
    scheduler.finalizeUtterance()
    expect(state.sockets).toHaveLength(2)
  } finally { scheduler.close() }
})
