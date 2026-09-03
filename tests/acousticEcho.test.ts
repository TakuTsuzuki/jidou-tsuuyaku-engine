import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: spawnMock }
})

import { AEC_FRAME_BYTES, AcousticEchoSession } from '../src/main/audio/acousticEcho'

interface FakeChild extends EventEmitter {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
}

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
}

function ready(child: FakeChild): void {
  child.stderr.write('{"ok":true,"protocol":"jido.audio-aec.protocol.v1"}\n')
}

function pcm(value: number): Buffer {
  const result = Buffer.alloc(AEC_FRAME_BYTES)
  for (let offset = 0; offset < result.length; offset += 2) result.writeInt16LE(value, offset)
  return result
}

describe('S62 Listen/me system-audio reference AEC', () => {
  beforeEach(() => spawnMock.mockReset())

  it('同時刻のremote+micを1回だけ処理し、分断stdoutを再結合する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const delivered: Array<{ processed: Buffer; raw: Buffer }> = []
    const session = new AcousticEchoSession({
      helperPath: '/tmp/audio-aec',
      onFrame: (processed, raw) => delivered.push({
        processed: Buffer.from(processed), raw: Buffer.from(raw)
      })
    })
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    session.setActive(true)
    ready(child)
    const remote = pcm(1_000)
    const mic = pcm(2_000)
    session.pushRemote(remote, 10_000)
    session.pushMic(mic, 10_010)

    expect(request.subarray(0, 4).toString()).toBe('JAE1')
    expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(remote)
    expect(request.subarray(16 + AEC_FRAME_BYTES)).toEqual(mic)
    const output = Buffer.concat([Buffer.from('JAO1'), request.subarray(4, 16), pcm(123)])
    child.stdout.write(output.subarray(0, 77))
    child.stdout.write(output.subarray(77))

    expect(delivered).toEqual([{ processed: pcm(123), raw: mic }])
    expect(session.counters()).toEqual({
      remoteInput: 1, remoteActive: 1,
      micInput: 1, rawMicActive: 1,
      processed: 1, processedActive: 1,
      rawFallback: 0, lateOrInvalid: 0,
      remoteMeanRms: 1_000, rawMicMeanRms: 2_000, processedMeanRms: 123
    })
    session.stop()
  })

  it('200ms deadline超過はrawを一度だけ返し、遅延応答を二重配信しない', async () => {
    vi.useFakeTimers()
    try {
      const child = fakeChild()
      spawnMock.mockReturnValue(child)
      const delivered: Buffer[] = []
      let request = Buffer.alloc(0)
      child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', maxLatencyMs: 200,
        onFrame: (processed) => delivered.push(Buffer.from(processed))
      })
      session.setActive(true)
      ready(child)
      const raw = pcm(999)
      session.pushMic(raw)
      await vi.advanceTimersByTimeAsync(201)
      expect(delivered).toEqual([raw])
      child.stdout.write(Buffer.concat([Buffer.from('JAO1'), request.subarray(4, 16), pcm(1)]))
      expect(delivered).toEqual([raw])
      expect(session.counters()).toEqual({
        remoteInput: 0, remoteActive: 0,
        micInput: 1, rawMicActive: 1,
        processed: 0, processedActive: 0,
        rawFallback: 1, lateOrInvalid: 1,
        remoteMeanRms: 0, rawMicMeanRms: 999, processedMeanRms: 0
      })
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('helper crashはpendingをrawへ戻しcaptureを止めず、次世代だけ再起動する', async () => {
    vi.useFakeTimers()
    try {
      const first = fakeChild()
      const second = fakeChild()
      spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
      const delivered: Buffer[] = []
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', restartDelayMs: 50,
        onFrame: (processed) => delivered.push(Buffer.from(processed))
      })
      session.setActive(true)
      ready(first)
      const raw = pcm(711)
      session.pushMic(raw)
      first.emit('close', 1, null)
      expect(delivered).toEqual([raw])
      await vi.advanceTimersByTimeAsync(51)
      expect(spawnMock).toHaveBeenCalledTimes(2)
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('readyを返さないhelperを有界時間でTERM→KILLし、close後だけ再起動する', async () => {
    vi.useFakeTimers()
    try {
      const first = fakeChild()
      const second = fakeChild()
      spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', readyTimeoutMs: 40, restartDelayMs: 30,
        onFrame: () => {}
      })
      session.setActive(true)
      await vi.advanceTimersByTimeAsync(41)
      expect(first.kill).toHaveBeenCalledWith('SIGTERM')
      expect(spawnMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(100)
      expect(first.kill).toHaveBeenCalledWith('SIGKILL')
      expect(spawnMock).toHaveBeenCalledTimes(1)
      first.emit('close', null, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(31)
      expect(spawnMock).toHaveBeenCalledTimes(2)
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('非Listen中はhelperを起動せず、micをそのまま一度だけ通す', () => {
    const delivered: Buffer[] = []
    const session = new AcousticEchoSession({
      helperPath: '/tmp/audio-aec',
      onFrame: (processed) => delivered.push(Buffer.from(processed))
    })
    const raw = pcm(321)
    session.pushMic(raw)
    expect(delivered).toEqual([raw])
    expect(spawnMock).not.toHaveBeenCalled()
    expect(session.counters().micInput).toBe(1)
  })

  it('closest remoteがskew上限外ならzero referenceを送る', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    const session = new AcousticEchoSession({
      helperPath: '/tmp/audio-aec', maxReferenceSkewMs: 20, onFrame: () => {}
    })
    session.setActive(true)
    ready(child)
    session.pushRemote(pcm(100), 1_000)
    session.pushMic(pcm(200), 1_100)
    expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(Buffer.alloc(AEC_FRAME_BYTES))
    session.stop()
  })
})

describe('S62 packaged audio-aec binary protocol', () => {
  it('materialized helper self-testとzero pair protocolが成立する', () => {
    const helper = join(process.cwd(), 'vendor/bin/audio-aec')
    const selfTest = spawnSync(helper, ['--self-test'], { encoding: 'utf8' })
    expect(selfTest.status).toBe(0)
    expect(selfTest.stderr).toContain('"selfTest":true')

    const header = Buffer.alloc(16)
    header.write('JAE1')
    header.writeUInt32LE(7, 4)
    header.writeBigUInt64LE(9n, 8)
    const result = spawnSync(helper, [], {
      input: Buffer.concat([header, Buffer.alloc(AEC_FRAME_BYTES * 2)])
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toHaveLength(16 + AEC_FRAME_BYTES)
    expect(result.stdout.subarray(0, 4).toString()).toBe('JAO1')
    expect(result.stdout.readUInt32LE(4)).toBe(7)
    expect(result.stdout.readBigUInt64LE(8)).toBe(9n)
    expect(result.stdout.subarray(16)).toEqual(Buffer.alloc(AEC_FRAME_BYTES))
  })
})
