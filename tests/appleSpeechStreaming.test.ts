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
  const session = await provider.start({sampleRate:16000,language:'ja',onEvent,onError:vi.fn()})
  child.stdout.write('{"type":"partial","stream":"fast","text":"予算は十万円","startMs":0,"endMs":900}\n')
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({text:'予算は十万円',isFinal:false}))
  await vi.advanceTimersByTimeAsync(1000)
  expect(Buffer.concat(controls).toString()).toBe('')
  child.stdout.write('{"type":"final","stream":"fast","text":"予算は十万円","startMs":0,"endMs":1500}\n')
  child.stdout.write('{"type":"final","stream":"accurate","text":"予算は百万円です。","startMs":0,"endMs":1500}\n')
  expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({text:'予算は百万円です。',isFinal:true}))
  session.flush!() // AppleSpeech sessions implement flush; the provider interface also permits non-flushable sessions.
  expect(Buffer.concat(controls).toString()).toBe('{"type":"finalize"}\n')
})

it.each(['error', 'complete', 'exit', 'close-timeout'])('S62-3 retains accurate text before terminal %s', async terminal => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    stdio: [null, null, null, new PassThrough()], exitCode: null, signalCode: null, kill: vi.fn()
  })
  mock.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({
    available:true,supported:{'en-US':true},installed:{'en-US':true}
  })))
  mock.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => child.stdout.write('{"type":"ready"}\n'))
    return child
  })
  const received: string[] = []
  const session = await new AppleSpeechStt({helperSrc:'source',helperBin:'helper',label:'Apple',
    locales:{en:'en-US'},readyTimeoutMs:8000,probeTimeoutMs:5000,assetTimeoutMs:600000})
    .start({sampleRate:16000,language:'en',onEvent:event=>{if(event.isFinal)received.push(event.text)},onError:()=>received.push('error')})
  child.stdout.write('{"type":"partial","stream":"fast","text":"Wrong. Next.","startMs":0,"endMs":2000}\n')
  child.stdout.write('{"type":"final","stream":"accurate","text":"Correct.","startMs":0,"endMs":1000,"contentEndMs":900}\n')
  expect(received).toEqual([])
  if (terminal === 'close-timeout') {
    const closing = session.close()
    await vi.advanceTimersByTimeAsync(3000)
    await closing
  } else {
    if (terminal === 'exit') child.emit('exit', 1, null)
    else child.stdout.write(`${JSON.stringify({type:terminal,message:'fast failed'})}\n`)
    if (terminal !== 'complete') expect(received).toEqual([])
    child.emit('close', 0, null)
  }
  expect(received).toEqual(['Correct.', ...(terminal !== 'complete' ? ['error'] : [])])
  child.stdout.write('{"type":"final","stream":"fast","text":"Wrong.","startMs":0,"endMs":2000}\n')
  expect(received.filter(text=>text==='Correct.')).toHaveLength(1)
})
