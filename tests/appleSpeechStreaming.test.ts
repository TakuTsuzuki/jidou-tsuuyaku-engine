import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('node:child_process', () => mock)
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
import { AppleSpeechStt, clearAppleSpeechReadinessCache } from '../src/main/pipeline/stt/appleSpeech'
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); clearAppleSpeechReadinessCache() })

it('S62-3 shows volatile text immediately and finalizes only on native final or explicit flush', async () => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    stdio: [null, null, null, new PassThrough()], exitCode: null, signalCode: null, kill: vi.fn()
  })
  const controls: Buffer[] = []
  child.stdio[3]!.on('data', chunk => controls.push(chunk))
  mock.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({available:true,supported:{'ja-JP':true},installed:{'ja-JP':true}})))
  mock.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => child.stdout.write('{"type":"ready"}\n'))
    return child
  })
  const onEvent = vi.fn()
  const provider = new AppleSpeechStt({helperSrc:'source',helperBin:'helper',label:'Apple',locales:{ja:'ja-JP'},
    readyTimeoutMs:8000,probeTimeoutMs:5000,assetTimeoutMs:600000,stability:{stabilityMs:350,minimumTextLength:4,minimumRangeMs:400}} as never)
  const session = await provider.start({language:'ja',onEvent,onError:vi.fn()})
  child.stdout.write('{"type":"partial","text":"予算は十万円","startMs":0,"endMs":900}\n')
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({text:'予算は十万円',isFinal:false}))
  await vi.advanceTimersByTimeAsync(1000)
  expect(Buffer.concat(controls).toString()).toBe('')
  child.stdout.write('{"type":"final","text":"予算は百万円です。","startMs":0,"endMs":1500}\n')
  expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({text:'予算は百万円です。',isFinal:true}))
  session.flush()
  expect(Buffer.concat(controls).toString()).toBe('{"type":"finalize"}\n')
})
