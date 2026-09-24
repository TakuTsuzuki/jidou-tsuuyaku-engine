import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('node:child_process', () => mock)
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
import { AppleSpeechStt, clearAppleSpeechReadinessCache } from '../src/main/pipeline/stt/appleSpeech'

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); clearAppleSpeechReadinessCache() })

it.each(['exit-before-stdio', 'fast-error-before-accurate'])('review: drains accurate final during close: %s', async terminal => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    stdio: [null, null, null, new PassThrough()], exitCode: null as number | null,
    signalCode: null, kill: vi.fn()
  })
  mock.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({
    available: true, supported: { 'en-US': true }, installed: { 'en-US': true }
  })))
  mock.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => child.stdout.write('{"type":"ready"}\n'))
    return child
  })
  const received: string[] = []
  const session = await new AppleSpeechStt({helperSrc:'source', helperBin:'helper', label:'Apple',
    locales:{en:'en-US'}, readyTimeoutMs:8000, probeTimeoutMs:5000, assetTimeoutMs:600000})
    .start({sampleRate:16000,language:'en', onEvent:event=>{ if(event.isFinal) received.push(event.text) },
      onError:()=>received.push('error')})
  child.stdout.write('{"type":"partial","stream":"fast","text":"Wrong.","startMs":0,"endMs":1000}\n')
  const closing = session.close()
  if (terminal === 'exit-before-stdio') {
    child.exitCode = 0
    child.emit('exit', 0, null)
  } else {
    child.stdout.write('{"type":"error","message":"fast finish failed"}\n')
  }
  child.stdout.write('{"type":"final","stream":"accurate","text":"Correct.","startMs":0,"endMs":1000,"contentEndMs":900}\n')
  child.stdout.write('{"type":"complete"}\n')
  child.stdout.end()
  if (child.exitCode === null) {
    child.exitCode = 0
    child.emit('exit', 0, null)
  }
  child.emit('close', 0, null)
  await closing
  expect(received.filter(text=>text==='Correct.')).toEqual(['Correct.'])
})
