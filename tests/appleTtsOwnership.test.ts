import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppleTts } from '../src/main/pipeline/tts/appleTts'

vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
vi.mock('node:fs/promises', () => ({ readFile: async () => Buffer.from('synthetic WAV'), unlink: async () => {} }))
const native = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('node:child_process', () => native)

class Helper extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  exitCode = null
  signalCode = null
  kill = vi.fn()
  requests: Array<{ id: number; cancel?: boolean }> = []
  constructor() {
    super()
    this.stdin.on('data', data => this.requests.push(JSON.parse(String(data))))
  }
  send(event: object): void { this.stdout.write(JSON.stringify(event) + '\n') }
}
let client: AppleTts
let helpers: Helper[]
function setup(): void {
  helpers = []
  native.spawn.mockImplementation(() => {
    const helper = new Helper()
    helpers.push(helper)
    return helper
  })
  client = new AppleTts({
    helperSrc: '/fixture', helperBin: '/fixture', label: 'ownership',
    idleShutdownMs: 90_000, requestTimeoutMs: 3000, locales: { zh: 'zh-CN' }
  })
}
const request = (voiceId: string | undefined = 'synthetic-voice') => client.synthesize('合成テスト', { voiceId, lang: 'zh' })
  .then(value => ({ value }), error => ({ error }))
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const finish = (helper: Helper) => {
  for (const { id, cancel } of helper.requests) if (!cancel) helper.send({ id, path: '/synthetic.wav' })
}
afterEach(() => { client?.dispose(); vi.useRealTimers(); vi.clearAllMocks() })

describe('S30-17 TTS helper lifetime ownership', () => {
  it('admits simultaneous cold synthesis to one helper', async () => {
    setup()
    const first = request()
    const second = request()
    await flush()
    expect(helpers).toHaveLength(1)
    helpers[0].send({ type: 'ready' })
    await flush()
    expect(helpers[0].requests).toHaveLength(2)
    finish(helpers[0])
    expect(await first).not.toHaveProperty('error')
    expect(await second).not.toHaveProperty('error')
  })
  it.each(['dispose', 'cancel'] as const)('%s during startup prevents late synthesis', async stop => {
    setup()
    const retired = request()
    client[stop]()
    await flush()
    expect(helpers).toHaveLength(0)
    expect(await retired).toHaveProperty('error')
  })
  it('cancel while selecting a voice prevents helper startup after the probe completes', async () => {
    setup()
    let finishProbe!: (error: null, stdout: string) => void
    native.execFile.mockImplementation((_bin, _args, _opts, callback) => { finishProbe = callback })
    const retired = client.synthesize('synthetic', { lang: 'zh' }).catch(error => error)
    await flush()
    client.cancel()
    finishProbe(null, JSON.stringify({ available: true, voices: { 'zh-CN': { id: 'synthetic-voice' } } }))
    await flush()
    expect(helpers).toHaveLength(0)
    expect(await retired).toBeInstanceOf(Error)
  })
  it('a retired helper cannot fail a replacement synthesis', async () => {
    setup()
    const retired = request()
    await flush()
    const old = helpers[0]
    old.send({ type: 'ready' })
    await flush()
    client.cancel()
    let cancelled = false
    void retired.then(() => { cancelled = true })
    await flush()
    expect(cancelled).toBe(true)
    const next = request()
    await flush()
    const current = helpers[1]
    current.send({ type: 'ready' })
    await flush()
    old.stdout.write('{"id":')
    old.emit('exit', 0)
    finish(current)
    expect(await next).toHaveProperty('value')
    expect(await retired).toHaveProperty('error')
    expect(current.kill).not.toHaveBeenCalled()
  })
  it('ready timeout retires the process and permits retry', async () => {
    vi.useFakeTimers()
    setup()
    const expired = request()
    await flush()
    await vi.advanceTimersByTimeAsync(30_001)
    expect(await expired).toHaveProperty('error')
    expect(helpers[0].kill).toHaveBeenCalled()
    const next = request()
    await flush()
    helpers[1].send({ type: 'ready' })
    await flush()
    finish(helpers[1])
    expect(await next).toHaveProperty('value')
  })
})
