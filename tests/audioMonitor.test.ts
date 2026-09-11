import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// S14-4 / CORE-2,8: exercise the actual monitor with every CoreAudio function
// replaced at the C API boundary. The fixture cannot open audio or a real device.
const apiNames = [
  'AudioObjectGetPropertyDataSize', 'AudioObjectGetPropertyData',
  'AudioComponentFindNext', 'AudioComponentInstanceNew', 'AudioUnitSetProperty',
  'AudioUnitInitialize', 'AudioOutputUnitStart', 'AudioUnitRender',
  'AudioOutputUnitStop', 'AudioUnitUninitialize', 'AudioComponentInstanceDispose'
]
const valueTypes = ['AudioObjectPropertyAddress', 'AudioObjectID', 'AudioComponentDescription']
const swift = spawnSync('xcrun', ['-f', 'swiftc'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' })

describe.skipIf(swift.status !== 0)('audio-monitor reports capture truth and releases its unit', { timeout: 15_000 }, () => {
  let dir: string
  let binary: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'audio-monitor-fixture-'))
    binary = join(dir, 'monitor')
    let source = readFileSync(join(process.cwd(), 'scripts/audio-monitor.swift'), 'utf8')
    const calls = [...source.matchAll(/\b(Audio(?:Object|Component|Unit|OutputUnit)\w+)\s*\(/g)].map(match => match[1])
    expect(calls.every(name => apiNames.includes(name) || valueTypes.includes(name)), `Unstubbed CoreAudio API: ${calls}`).toBe(true)
    for (const name of apiNames) source = source.replace(new RegExp(`\\b${name}\\(`, 'g'), `fixture${name}(`)
    const remaining = [...source.matchAll(/\b(Audio(?:Object|Component|Unit|OutputUnit)\w+)\s*\(/g)].map(match => match[1])
    expect(remaining.every(name => valueTypes.includes(name))).toBe(true)
    const fixture = readFileSync(join(process.cwd(), 'tests/fixtures/audioMonitorApi.swift'), 'utf8')
    writeFileSync(join(dir, 'main.swift'), `${fixture}\n${source}`)
    const compile = spawnSync('xcrun', ['swiftc', join(dir, 'main.swift'), '-o', binary], {
      encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL'
    })
    expect(compile.status, compile.error?.message ?? compile.stderr).toBe(0)
  }, 180_000)

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function run(fail = '', mode = 'tone', args = ['Synthetic "Mic"', '10']) {
    const startedAt = performance.now()
    const result = spawnSync(binary, args, {
      // A cold Swift process can take over 2s under the full suite's load.
      // Keep a finite deadline; timeout/signal must fail before parsing monitor output.
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL',
      env: { ...process.env, MONITOR_FIXTURE_FAIL: fail, MONITOR_FIXTURE_MODE: mode }
    })
    const diagnostic = JSON.stringify({
      fail, mode, elapsedMs: Math.round(performance.now() - startedAt),
      status: result.status, signal: result.signal,
      error: result.error && { message: result.error.message, code: (result.error as NodeJS.ErrnoException).code },
      stdout: result.stdout, stderr: result.stderr
    })
    expect(result.error, diagnostic).toBeUndefined()
    expect(result.signal, diagnostic).toBeNull()
    const events = result.stderr.trim().split('\n').filter(Boolean).map(line => {
      try { return JSON.parse(line) as Record<string, unknown> } catch { return { invalidJson: line } }
    })
    const calls = events.flatMap(event => typeof event.fixtureCall === 'string' ? [event.fixtureCall] : [])
    const samples = result.stdout.trim().split('\n').filter(Boolean).map(line => {
      const [at, rms, extra] = line.split(/\s+/)
      expect(extra).toBeUndefined()
      expect(Number(at)).toBeGreaterThan(0)
      return Number(rms)
    })
    return { ...result, events, calls, samples }
  }

  it.each([
    'list-size', 'list-devices', 'device-name', 'sample-rate', 'find-component',
    'create-unit', 'enable-input', 'disable-output', 'set-device', 'set-format',
    'set-callback', 'initialize', 'start'
  ])('%s failure never claims ready or fabricates silence', operation => {
    const result = run(operation)
    expect(result.status, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation }))
    if (operation !== 'find-component') expect(result.events).toContainEqual(expect.objectContaining({ operation, status: -666 }))
    expect(result.events.some(event => event.ok === true)).toBe(false)
    expect(result.stdout).toBe('')
    expect(result.events.some(event => event.invalidJson)).toBe(false)
    if (result.calls.includes('enable-input')) expect(result.calls.at(-1)).toBe('dispose')
    if (operation === 'start') expect(result.calls.slice(-2)).toEqual(['uninitialize', 'dispose'])
  })

  it('reports ready after actual start, measures PCM and cleans up on SIGTERM', () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: true, device: 'Synthetic "Mic"', rate: 48000 }))
    expect(result.events.findIndex(event => event.ok === true)).toBeGreaterThan(result.events.findIndex(event => event.fixtureCall === 'start'))
    expect(result.samples.filter(Number.isFinite).length).toBeGreaterThan(0)
    expect(result.samples.filter(Number.isFinite).every(value => value === 0.25)).toBe(true)
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it('SIGINT interrupts even a long polling interval and releases capture', () => {
    const result = run('', 'interrupt', ['Synthetic', '60000'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it.each(['silence', 'no-callback', 'no-samples'])('distinguishes %s from missing PCM', mode => {
    const result = run('', mode)
    expect(result.status, result.stderr).toBe(0)
    const state = mode === 'silence' ? 'samples' : mode
    expect(result.events).toContainEqual(expect.objectContaining({ event: 'observation', state }))
    expect(result.samples.length).toBeGreaterThan(0)
    if (mode === 'silence') {
      expect(result.samples.filter(Number.isFinite)).toContain(0)
    } else {
      expect(result.samples.every(Number.isNaN)).toBe(true)
    }
  })

  it('reports a render error and still cleans up every initialized resource', () => {
    const result = run('render')
    expect(result.status, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'render', status: -666 }))
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
    expect(result.samples).not.toContain(0)
  })

  it('does not lose a render failure arriving during stop', () => {
    const result = run('', 'render-on-stop')
    expect(result.status, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'render', status: -666 }))
    expect(result.calls.slice(-2)).toEqual(['uninitialize', 'dispose'])
  })

  it.each(['missing-buffer', 'short-buffer'])('rejects %s instead of reporting zero or reading beyond PCM', mode => {
    const result = run('', mode)
    expect(result.status, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'render' }))
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it('preserves all cleanup failures and attempts remaining cleanup', () => {
    const result = run('stop,uninitialize,dispose')
    expect(result.status, result.stderr).toBe(1)
    for (const operation of ['stop', 'uninitialize', 'dispose']) {
      expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation, status: -666 }))
    }
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it('rejects invalid sample rate before configuring or starting capture', () => {
    const result = run('', 'invalid-rate')
    expect(result.status, result.stderr).toBe(1)
    expect(result.calls).not.toContain('create-unit')
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'sample-rate' }))
  })

  it('rejects a missing unit without force-unwrapping or claiming ready', () => {
    const result = run('', 'missing-unit')
    expect(result.status, result.stderr).toBe(1)
    expect(result.calls).not.toContain('enable-input')
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'create-unit' }))
    expect(result.events.some(event => event.ok === true)).toBe(false)
  })

  it('reports an unmatched quoted device as structured JSON', () => {
    const result = run('', 'tone', ['Missing "Mic"'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'find-device', error: 'device not found: Missing "Mic"' }))
    expect(result.calls).not.toContain('create-unit')
  })

  it.each(['0', '-1', 'invalid'])('rejects invalid polling interval %s without opening a unit', interval => {
    const result = run('', 'tone', ['Synthetic', interval])
    expect(result.status, result.stderr).toBe(1)
    expect(result.calls).toEqual([])
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, operation: 'arguments' }))
  })
})
