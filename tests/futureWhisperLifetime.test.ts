import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureServer, stopAllServers, type WhisperPoolConfig } from '../experimental/whisper/serverPool'
const fakes = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('node:child_process', () => fakes)
beforeEach(() => vi.clearAllMocks())
afterEach(() => { stopAllServers(); vi.unstubAllGlobals() })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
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
