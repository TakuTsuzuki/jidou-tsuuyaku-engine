import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), needsBuild: vi.fn(() => false), execFile: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn, execFile: mocks.execFile }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/audio-status-reader-test' }, dialog: {} }))
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: mocks.needsBuild }))
vi.mock('node:fs', async (original) => ({ ...await original<typeof import('node:fs')>(), mkdirSync: vi.fn() }))
import { AudioStatusReader } from '../src/main/audioSetup'

const status = (defaultInput = 'mic') => ({
  defaultInput, defaultOutput: 'speaker',
  devices: [{ uid: 'mic', name: 'Microphone', inputs: 1, outputs: 0 }]
})
class Child extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn(() => true)
  requests: { id: string }[] = []
  constructor() {
    super()
    this.stdin.on('data', (chunk) => this.requests.push(JSON.parse(String(chunk))))
  }
  reply(value = status(), id = this.requests.at(-1)!.id) {
    this.stdout.emit('data', JSON.stringify({ id, status: value }) + '\n')
  }
}
const tick = () => vi.advanceTimersByTimeAsync(0)

describe('S7-7 / S33-4a reusable fresh audio status reader', () => {
  let children: Child[]
  let reader: AudioStatusReader
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.needsBuild.mockReturnValue(false)
    mocks.execFile.mockReset()
    children = []
    mocks.spawn.mockReset().mockImplementation(() => {
      const child = new Child()
      children.push(child)
      return child
    })
    reader = new AudioStatusReader({ helperBin: '/fixture/audio-setup', timeoutMs: 50 })
  })
  afterEach(() => { reader?.stop(); vi.useRealTimers() })

  it('uses one child while querying a fresh snapshot for every sequential request', async () => {
    const first = reader.read()
    await tick()
    children[0].reply()
    expect(await first).toEqual(status())
    const second = reader.read()
    await tick()
    expect(children).toHaveLength(1)
    expect(children[0].requests).toHaveLength(2)
    children[0].reply(status('new-mic'))
    expect(await second).toEqual(status('new-mic'))
    expect(mocks.spawn.mock.calls[0].slice(0, 2)).toEqual(['/fixture/audio-setup', ['serve-status']])
    expect(mocks.execFile).not.toHaveBeenCalled()
  })

  it('kills a timed-out generation and ignores its late data and exit after a new read', async () => {
    const failed = reader.read().catch((e: Error) => e.message)
    await tick()
    const old = children[0]
    await vi.advanceTimersByTimeAsync(51)
    expect(await failed).toMatch(/timeout/)
    expect(old.kill).toHaveBeenCalled()
    const next = reader.read()
    await tick()
    old.reply(status('stale'))
    old.emit('exit', 0)
    children[1].reply(status('current'))
    expect(await next).toEqual(status('current'))
  })

  it('serializes native requests on one child without reusing an earlier request snapshot', async () => {
    const first = reader.read()
    const second = reader.read()
    await tick()
    expect(children).toHaveLength(1)
    expect(children[0].requests).toHaveLength(2)
    children[0].reply(status('first'), children[0].requests[0].id)
    children[0].reply(status('second'), children[0].requests[1].id)
    expect(await first).toEqual(status('first'))
    expect(await second).toEqual(status('second'))
  })

  it.each(['eof', 'exit', 'error', 'json', 'shape', 'id', 'oversized'])('rejects %s and can retry', async (failure) => {
    const result = reader.read().catch((e: Error) => e.message)
    await tick()
    const child = children[0]
    if (failure === 'eof') child.stdout.emit('end')
    if (failure === 'exit') child.emit('exit', 1)
    if (failure === 'error') child.emit('error', new Error('spawn failed'))
    if (failure === 'json') child.stdout.emit('data', 'not json\n')
    if (failure === 'shape') child.stdout.emit('data', JSON.stringify({ id: child.requests[0].id, status: {} }) + '\n')
    if (failure === 'id') child.reply(status(), 'wrong-request')
    if (failure === 'oversized') child.stdout.emit('data', 'x'.repeat(65_537))
    expect(await result).toEqual(expect.any(String))
    expect(child.kill).toHaveBeenCalled()
    const next = reader.read()
    await tick()
    children[1].reply()
    expect(await next).toEqual(status())
  })

  it('stop rejects pending work and permits a fresh later interval', async () => {
    const pending = reader.read().catch((e: Error) => e.message)
    await tick()
    reader.stop()
    expect(await pending).toMatch(/stopped/)
    expect(children[0].stdin.destroyed).toBe(true)
    expect(children[0].kill).toHaveBeenCalled()
    const next = reader.read()
    await tick()
    children[0].reply(status('stale'))
    children[1].reply()
    expect(await next).toEqual(status())
  })

  it('stop before asynchronous preparation finishes prevents a late spawn', async () => {
    let finish!: () => void
    mocks.needsBuild.mockReturnValue(true)
    mocks.execFile.mockImplementation((_file, _args, ...rest: unknown[]) => {
      const callback = rest.at(-1) as (error: Error | null, result?: unknown) => void
      finish = () => callback(null, { stdout: '', stderr: '' })
    })
    const pending = reader.read().catch((e: Error) => e.message)
    reader.stop()
    finish()
    await tick()
    expect(await pending).toMatch(/stopped/)
    expect(children).toHaveLength(0)
  })
})
