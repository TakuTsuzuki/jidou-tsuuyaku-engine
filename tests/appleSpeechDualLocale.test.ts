import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('node:child_process', () => mock)
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
import { AppleSpeechStt, clearAppleSpeechReadinessCache } from '../src/main/pipeline/stt/appleSpeech'
import type { SttEvent } from '../src/main/pipeline/stt/SttProvider'

afterEach(() => { vi.clearAllMocks(); clearAppleSpeechReadinessCache() })

function fakeHelper(installed: Record<string, boolean>, secondaryStarted: boolean) {
  const control = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    stdio: [null, null, null, control], exitCode: null as number | null, signalCode: null, kill: vi.fn()
  })
  mock.execFile.mockImplementation((_file, args: string[], _options, done) => {
    const locale = args[1]
    done(null, JSON.stringify({ available: true, supported: { [locale]: true }, installed: { [locale]: installed[locale] === true } }))
  })
  mock.spawn.mockImplementation(() => {
    void Promise.resolve().then(() => child.stdout.write(`${JSON.stringify({ type: 'ready', secondary: secondaryStarted })}\n`))
    return child
  })
  const write = (event: object): void => { child.stdout.write(`${JSON.stringify(event)}\n`) }
  return { child, control, write }
}

const stt = (): AppleSpeechStt => new AppleSpeechStt({ helperSrc: 'source', helperBin: 'helper', label: 'Apple',
  locales: { en: 'en-US', ja: 'ja-JP' }, readyTimeoutMs: 8000, probeTimeoutMs: 5000, assetTimeoutMs: 600000 })

const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

describe('S62-5 AppleSpeechSession dual-locale wiring', () => {
  it('starts the other lane language as a secondary locale when its asset is installed', async () => {
    fakeHelper({ 'en-US': true, 'ja-JP': true }, true)
    await stt().start({ language: 'en', secondaryLanguage: 'ja', sampleRate: 16000, onEvent: () => {}, onError: () => {} })
    expect(mock.spawn.mock.calls[0][1]).toEqual(['run', '--locale', 'en-US', '--secondary-locale', 'ja-JP', '--control-fd', '3'])
  })

  it('stays single-locale when the secondary asset is missing or the languages are equal', async () => {
    fakeHelper({ 'en-US': true, 'ja-JP': false }, false)
    await stt().start({ language: 'en', secondaryLanguage: 'ja', sampleRate: 16000, onEvent: () => {}, onError: () => {} })
    await stt().start({ language: 'en', secondaryLanguage: 'en', sampleRate: 16000, onEvent: () => {}, onError: () => {} })
    expect(mock.spawn.mock.calls.map(call => call[1])).toEqual([
      ['run', '--locale', 'en-US', '--control-fd', '3'],
      ['run', '--locale', 'en-US', '--control-fd', '3']
    ])
  })

  it('publishes secondary-language speech as its own final with the secondary language', async () => {
    const helper = fakeHelper({ 'en-US': true, 'ja-JP': true }, true)
    const events: SttEvent[] = []
    await stt().start({ language: 'en', secondaryLanguage: 'ja', sampleRate: 16000,
      onEvent: event => events.push(event), onError: () => {} })
    helper.write({ type: 'partial', stream: 'secondary-fast', text: '納期について', startMs: 0, endMs: 1400 })
    helper.write({ type: 'final', stream: 'accurate', text: 'Kinitsuite.', startMs: 0, endMs: 1600,
      finalizedThroughMs: 1600, contentEndMs: 1500, tokens: [{ text: 'Kinitsuite.', startMs: 0, endMs: 1500, confidence: 0.1 }] })
    helper.write({ type: 'final', stream: 'secondary', text: '納期について。', startMs: 0, endMs: 1600,
      finalizedThroughMs: 1600, tokens: [{ text: '納期について。', startMs: 0, endMs: 1500, confidence: 0.95 }] })
    await tick()
    expect(events.filter(event => event.isFinal)).toEqual([
      expect.objectContaining({ text: '納期について。', lang: 'ja', isFinal: true })
    ])
  })

  it('ignores secondary events when the helper did not start a secondary analyzer', async () => {
    const helper = fakeHelper({ 'en-US': true, 'ja-JP': true }, false)
    const events: SttEvent[] = []
    await stt().start({ language: 'en', secondaryLanguage: 'ja', sampleRate: 16000,
      onEvent: event => events.push(event), onError: () => {} })
    helper.write({ type: 'final', stream: 'secondary', text: '納期。', startMs: 0, endMs: 900, finalizedThroughMs: 900,
      tokens: [{ text: '納期。', startMs: 0, endMs: 900, confidence: 0.95 }] })
    await tick()
    expect(events).toEqual([])
  })
})
