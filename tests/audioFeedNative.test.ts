import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// S33-4a / CORE-2,3,8: run the whole production helper with all CoreAudio calls
// replaced. A future unhandled API fails this check before compilation/execution.
const apiNames = [
  'AudioObjectGetPropertyDataSize', 'AudioObjectGetPropertyData',
  'AudioComponentFindNext', 'AudioComponentInstanceNew', 'AudioUnitSetProperty',
  'AudioUnitInitialize', 'AudioOutputUnitStart', 'AudioUnitRender',
  'AudioOutputUnitStop', 'AudioUnitUninitialize', 'AudioComponentInstanceDispose'
]
const valueTypes = [
  'AudioObjectPropertyAddress', 'AudioObjectID', 'AudioComponentDescription',
  'AudioStreamBasicDescription', 'AudioBufferList', 'AudioBuffer'
]
const swift = spawnSync('xcrun', ['-f', 'swiftc'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' })

vi.setConfig({ testTimeout: 20_000 })

describe.skipIf(swift.status !== 0)('S33-4a audio-feed owns raw input without becoming a writer', () => {
  let directory: string
  let binary: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'audio-feed-fixture-'))
    binary = join(directory, 'feed')
    let source = readFileSync(join(process.cwd(), 'scripts/audio-feed.swift'), 'utf8')
    const calls = [...source.matchAll(/\b(Audio\w+)\s*\(/g)].map(match => match[1])
    expect(calls.every(name => apiNames.includes(name) || valueTypes.includes(name)), `Unstubbed CoreAudio API: ${calls}`).toBe(true)
    for (const name of apiNames) source = source.replace(new RegExp(`\\b${name}\\(`, 'g'), `fixture${name}(`)
    const remaining = [...source.matchAll(/\b(Audio\w+)\s*\(/g)].map(match => match[1])
    expect(remaining.every(name => valueTypes.includes(name))).toBe(true)
    const fixture = readFileSync(join(process.cwd(), 'tests/fixtures/audioFeedApi.swift'), 'utf8')
    writeFileSync(join(directory, 'main.swift'), `${fixture}\n${source}`)
    const compile = spawnSync('xcrun', ['swiftc', '-module-cache-path', join(directory, 'swift-cache'), join(directory, 'main.swift'), '-o', binary], {
      encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL'
    })
    expect(compile.status, compile.error?.message ?? compile.stderr).toBe(0)
  }, 180_000)

  afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  async function run(options: { vpio?: boolean; outputs?: number; fail?: string } = {}) {
    const result = await new Promise<{ code: number | null; signal: string | null; stdout: Buffer; stderr: string }>((resolve, reject) => {
      const child = spawn(binary, ['Synthetic', '1', '0', options.vpio ? '1' : '0', '48000', '4'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, FEED_FIXTURE_FAIL: options.fail ?? '', FEED_FIXTURE_OUTPUT_STREAMS: String(options.outputs ?? 1) }
      })
      const stdout: Buffer[] = []
      let stderr = ''
      // AP-94 T1: 2 秒の強制終了は「fixture が自己終了しない」ときの安全網であり、正常経路の期限ではない。
      // 全体実行の負荷下では AUHAL 開始+取込が 2 秒を超えて誤失敗した(2026-09-16 に 3 回観測)。
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000)
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
      child.once('error', error => { clearTimeout(timeout); reject(error) })
      child.once('close', (code, signal) => {
        clearTimeout(timeout)
        resolve({ code, signal, stdout: Buffer.concat(stdout), stderr })
      })
      // Keep stdin open until the fixture's SIGTERM so real capture can run.
    })
    expect(result.signal, result.stderr).toBeNull()
    const events = result.stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
    const calls = events.flatMap(event => typeof event.fixtureCall === 'string' ? [event.fixtureCall] : [])
    return { ...result, events, calls }
  }

  it.each([0, 1])('raw HAL disables output with %i output streams and emits actual captured PCM', async outputs => {
    const result = await run({ outputs })
    expect(result.code, result.stderr).toBe(0)
    expect(result.events).toContainEqual({ fixtureCall: 'find-component', kind: 'raw' })
    expect(result.events).toContainEqual({ fixtureCall: 'enable-input', value: 1 })
    expect(result.events).toContainEqual({ fixtureCall: 'disable-output', value: 0 })
    expect(result.calls.indexOf('disable-output')).toBeLessThan(result.calls.indexOf('set-device'))
    expect(result.calls).not.toContain('output-streams')
    expect(result.calls).not.toContain('disable-agc')
    expect([...new Int16Array(result.stdout.buffer, result.stdout.byteOffset, result.stdout.length / 2)]).toEqual([8192, -8192, 16384, -16384])
    expect(result.events.findIndex(event => event.ok === true)).toBeGreaterThan(result.events.findIndex(event => event.fixtureCall === 'start'))
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it('raw HAL does not depend on an output stream property read', async () => {
    const result = await run({ fail: 'output-streams' })
    expect(result.code, result.stderr).toBe(0)
    expect(result.events).toContainEqual({ fixtureCall: 'disable-output', value: 0 })
    expect(result.calls).not.toContain('output-streams')
  })

  it.each([0, 1])('VPIO preserves its existing output behavior with %i output streams', async outputs => {
    const result = await run({ vpio: true, outputs })
    expect(result.code, result.stderr).toBe(0)
    expect(result.events).toContainEqual({ fixtureCall: 'find-component', kind: 'vpio' })
    expect(result.calls.includes('disable-output')).toBe(outputs === 0)
    expect(result.calls).toContain('disable-agc')
    expect(result.stdout.length).toBe(8)
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })

  it('VPIO keeps AGC configuration failure nonfatal', async () => {
    const result = await run({ vpio: true, fail: 'disable-agc' })
    expect(result.code, result.stderr).toBe(0)
    expect(result.events.some(event => event.ok === true)).toBe(true)
    expect(result.stdout.length).toBe(8)
  })

  it.each([
    ['enable-input', 'enable input'], ['disable-output', 'disable output'],
    ['set-device', 'current device'], ['set-format', 'stream format'],
    ['set-callback', 'input callback'], ['initialize', 'AudioUnitInitialize'], ['start', 'AudioOutputUnitStart']
  ])('%s failure reports no readiness and disposes only acquired resources', async (fail, operation) => {
    const result = await run({ fail })
    expect(result.code, result.stderr).toBe(1)
    expect(result.events).toContainEqual(expect.objectContaining({ ok: false, error: expect.stringContaining(operation) }))
    expect(result.events.some(event => event.ok === true)).toBe(false)
    expect(result.stdout.length).toBe(0)
    expect(result.calls).not.toContain('stop')
    expect(result.calls.filter(call => ['uninitialize', 'dispose'].includes(call))).toEqual(fail === 'start' ? ['uninitialize', 'dispose'] : ['dispose'])
    if (fail !== 'start') expect(result.calls).not.toContain('start')
  })

  it('cleanup attempts uninitialize and dispose even if stopping fails', async () => {
    const result = await run({ fail: 'stop,uninitialize,dispose' })
    expect(result.calls.slice(-3)).toEqual(['stop', 'uninitialize', 'dispose'])
  })
})
