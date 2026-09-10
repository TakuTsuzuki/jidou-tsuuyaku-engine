import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppleFmClient, type AppleFmOptions } from '../src/main/pipeline/appleFm'

vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
const native = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: native.spawn, execFile: vi.fn() }))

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

const opts: AppleFmOptions = {
  helperSrc: '/fixture', helperBin: '/fixture', label: 'ownership',
  idleShutdownMs: 90_000, maxPromptChars: 6000, defaultMaxTokens: 700,
  inactivityTimeoutMs: 3000, temperature: 0.3
}
let client: AppleFmClient
let helpers: Helper[]
function setup(): AppleFmClient {
  helpers = []
  native.spawn.mockImplementation(() => {
    const helper = new Helper()
    helpers.push(helper)
    return helper
  })
  return client = new AppleFmClient(opts)
}
const request = (client: AppleFmClient, signal?: AbortSignal) => client.chat.completions.create({
  model: 'apple-fm', messages: [{ role: 'user', content: 'synthetic meeting' }]
}, { signal }).then(value => ({ value }), error => ({ error }))
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const finish = (helper: Helper, text: string) => {
  const id = helper.requests.find(req => !req.cancel)!.id
  helper.send({ id, delta: text })
  helper.send({ id, done: true })
}

afterEach(() => {
  client?.dispose()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('S30-15 FM helper lifetime ownership', () => {
  it('admits simultaneous cold requests to one helper', async () => {
    setup()
    const first = request(client)
    const second = request(client)
    await flush()
    expect(helpers).toHaveLength(1)
    helpers[0].send({ type: 'ready' })
    await flush()
    expect(helpers[0].requests).toHaveLength(2)
    for (const { id } of helpers[0].requests) helpers[0].send({ id, done: true })
    expect(await first).not.toHaveProperty('error')
    expect(await second).not.toHaveProperty('error')
  })

  it('dispose during startup prevents a delayed spawn and permits a fresh request', async () => {
    setup()
    const retired = request(client)
    client.dispose()
    await flush()
    expect(helpers).toHaveLength(0)
    expect(await retired).toHaveProperty('error')
    const next = request(client)
    await flush()
    helpers[0].send({ type: 'ready' })
    await flush()
    finish(helpers[0], 'new meeting')
    expect(await next).toMatchObject({ value: { choices: [{ message: { content: 'new meeting' } }] } })
  })

  it('retired stdout and exit cannot reject or contaminate the replacement request', async () => {
    setup()
    const retired = request(client)
    await flush()
    const old = helpers[0]
    old.send({ type: 'ready' })
    await flush()
    client.dispose()
    const next = request(client)
    await flush()
    const current = helpers[1]
    current.send({ type: 'ready' })
    await flush()
    const id = current.requests[0].id
    old.stdout.write('{"id":')
    old.send({ id, error: 'late old failure' })
    old.emit('exit', 0)
    finish(current, 'current result')
    expect(await next).toMatchObject({ value: { choices: [{ message: { content: 'current result' } }] } })
    expect(await retired).toHaveProperty('error')
    expect(current.kill).not.toHaveBeenCalled()
  })

  it('abort while waiting for ready returns immediately without cancelling another caller', async () => {
    setup()
    const controller = new AbortController()
    const cancelled = request(client, controller.signal)
    const surviving = request(client)
    await flush()
    controller.abort()
    let settled = false
    void cancelled.then(() => { settled = true })
    await flush()
    expect(settled).toBe(true)
    helpers[0].send({ type: 'ready' })
    await flush()
    expect(helpers[0].requests).toHaveLength(1)
    finish(helpers[0], 'survived')
    expect(await cancelled).toHaveProperty('error')
    expect(await surviving).not.toHaveProperty('error')
  })

  it('retires a helper after ready timeout so the next request can recover', async () => {
    vi.useFakeTimers()
    setup()
    const expired = request(client)
    await flush()
    await vi.advanceTimersByTimeAsync(30_001)
    expect(await expired).toHaveProperty('error')
    expect(helpers[0].kill).toHaveBeenCalled()
    const next = request(client)
    await flush()
    expect(helpers).toHaveLength(2)
    helpers[1].send({ type: 'ready' })
    await flush()
    finish(helpers[1], 'recovered')
    expect(await next).not.toHaveProperty('error')
  })

  it('stdin errors fail owned work without escaping as an uncaught process error', async () => {
    setup()
    const failed = request(client)
    await flush()
    helpers[0].send({ type: 'ready' })
    await flush()
    expect(() => helpers[0].stdin.emit('error', new Error('broken pipe'))).not.toThrow()
    expect(await failed).toHaveProperty('error.message', 'broken pipe')
    expect(helpers[0].kill).toHaveBeenCalled()
  })
})
