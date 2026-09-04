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
import type { AudioFrameTiming } from '../src/main/audio/frameTimeline'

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

function timing(sequence: number, audioTimeMs = 10_000 + sequence * 50, streamGeneration = 1): AudioFrameTiming {
  return { streamGeneration, sequence, audioTimeMs, discontinuity: sequence === 0 }
}

describe('S64 Listen/me system-audio reference AEC', () => {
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
    session.pushRemote(remote, timing(0, 10_000))
    session.pushMic(mic, timing(0, 10_010))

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
      session.pushMic(raw, timing(0))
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
      session.pushMic(raw, timing(0))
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
    session.pushMic(raw, timing(0))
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
      helperPath: '/tmp/audio-aec', maxReferenceSkewMs: 20, referenceWaitMs: 0,
      onFrame: () => {}
    })
    session.setActive(true)
    ready(child)
    session.pushRemote(pcm(100), timing(0, 1_000))
    session.pushMic(pcm(200), timing(0, 1_100))
    expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(Buffer.alloc(AEC_FRAME_BYTES))
    session.stop()
  })

  it('burst内のaudio timeでremoteを1対1消費し、同じ参照を再利用しない', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    const session = new AcousticEchoSession({
      helperPath: '/tmp/audio-aec', onFrame: () => {}
    })
    session.setActive(true)
    ready(child)
    for (let index = 0; index < 3; index += 1) {
      session.pushRemote(pcm(100 + index), timing(index))
    }
    for (let index = 0; index < 3; index += 1) {
      session.pushMic(pcm(200 + index), timing(index))
    }
    const packetBytes = 16 + AEC_FRAME_BYTES * 2
    expect(request).toHaveLength(packetBytes * 3)
    expect([0, 1, 2].map((index) =>
      request.readInt16LE(index * packetBytes + 16)
    )).toEqual([100, 101, 102])
    session.stop()
  })

  it('既存captureの途中でAECを有効化しても最初に観測したowner位置から開始する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    const session = new AcousticEchoSession({ helperPath: '/tmp/audio-aec', onFrame: () => {} })
    session.setActive(true)
    ready(child)
    session.pushRemote(pcm(121), timing(5, 11_000))
    session.pushMic(pcm(221), timing(9, 11_000))
    expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(pcm(121))
    session.stop()
  })

  it('remoteが少し遅れても期限内なら対応frameを待ち、欠落時だけzero-fillする', async () => {
    vi.useFakeTimers()
    try {
      const child = fakeChild()
      spawnMock.mockReturnValue(child)
      let request = Buffer.alloc(0)
      child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', referenceWaitMs: 25, onFrame: () => {}
      })
      session.setActive(true)
      ready(child)
      session.pushMic(pcm(300), timing(0))
      expect(request).toHaveLength(0)
      session.pushRemote(pcm(111), timing(0))
      expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(pcm(111))

      session.pushMic(pcm(301), timing(1))
      await vi.advanceTimersByTimeAsync(26)
      const packetBytes = 16 + AEC_FRAME_BYTES * 2
      expect(request.subarray(packetBytes + 16, packetBytes + 16 + AEC_FRAME_BYTES))
        .toEqual(Buffer.alloc(AEC_FRAME_BYTES))
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('capture再起動のdiscontinuityは旧pendingを一度だけrawへ戻してAEC状態世代を進める', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const delivered: Buffer[] = []
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    const session = new AcousticEchoSession({
      helperPath: '/tmp/audio-aec', referenceWaitMs: 1_000,
      onFrame: (processed) => delivered.push(Buffer.from(processed))
    })
    session.setActive(true)
    ready(child)
    const oldRaw = pcm(401)
    session.pushMic(oldRaw, timing(0, 10_000, 1))
    session.pushMic(pcm(402), timing(0, 20_000, 2))
    expect(delivered).toEqual([oldRaw])
    session.pushRemote(pcm(99), timing(0, 20_000, 1))
    expect(request.readUInt32LE(4)).toBeGreaterThan(1)
    expect(request.subarray(16, 16 + AEC_FRAME_BYTES)).toEqual(pcm(99))
    session.stop()
  })

  it('system tap handle再作成後の新しい世代のfar-end referenceを受理する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    let request = Buffer.alloc(0)
    child.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
    const session = new AcousticEchoSession({ helperPath: '/tmp/audio-aec', onFrame: () => {} })
    session.setActive(true)
    ready(child)

    session.pushRemote(pcm(101), timing(0, 10_000, 1))
    session.pushMic(pcm(201), timing(0, 10_000, 1))
    const packetBytes = 16 + AEC_FRAME_BYTES * 2
    child.stdout.write(Buffer.concat([
      Buffer.from('JAO1'), request.subarray(4, 16), pcm(301)
    ]))

    session.pushRemote(pcm(102), timing(0, 10_050, 2))
    session.pushMic(pcm(202), timing(1, 10_050, 1))
    expect(request).toHaveLength(packetBytes * 2)
    expect(request.subarray(packetBytes + 16, packetBytes + 16 + AEC_FRAME_BYTES))
      .toEqual(pcm(102))
    expect(request.readUInt32LE(packetBytes + 4)).toBeGreaterThan(request.readUInt32LE(4))
    session.stop()
  })

  it('timeoutでtransportを即fenceし、stdin async error後もpendingをraw exact-onceで戻す', async () => {
    vi.useFakeTimers()
    try {
      const first = fakeChild()
      const second = fakeChild()
      spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
      const delivered: Buffer[] = []
      let requestBytes = 0
      first.stdin.on('data', (chunk: Buffer) => { requestBytes += chunk.byteLength })
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', maxLatencyMs: 40, restartDelayMs: 20,
        onFrame: (processed) => delivered.push(Buffer.from(processed))
      })
      session.setActive(true)
      ready(first)
      // TERM前に改行なしready statusが残っても、close時に再受理しない。
      first.stderr.write('{"ok":true,"protocol":"jido.audio-aec.protocol.v1"}')
      const firstRaw = pcm(501)
      const secondRaw = pcm(502)
      session.pushMic(firstRaw, timing(0))
      await vi.advanceTimersByTimeAsync(41)
      expect(delivered).toEqual([firstRaw])
      expect(first.stdin.writableEnded).toBe(true)
      const bytesBeforeFence = requestBytes

      // A terminating helper must not be able to announce ready again and reopen writes.
      ready(first)
      session.pushMic(secondRaw, timing(1))
      expect(requestBytes).toBe(bytesBeforeFence)
      expect(delivered).toEqual([firstRaw])
      first.emit('close', 1, null)
      expect(requestBytes).toBe(bytesBeforeFence)
      expect(delivered).toEqual([firstRaw, secondRaw])
      expect(() => first.stdin.emit('error', new Error('EPIPE'))).not.toThrow()
      await vi.advanceTimersByTimeAsync(21)
      expect(spawnMock).toHaveBeenCalledTimes(2)
      expect(delivered).toEqual([firstRaw, secondRaw])
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['bad-magic', 'wrong-generation', 'unknown-sequence'] as const)(
    '%s応答はpending rawを一度だけ戻しhelperを再起動する',
    async (fault) => {
      vi.useFakeTimers()
      try {
        const first = fakeChild()
        const second = fakeChild()
        spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
        const delivered: Buffer[] = []
        let request = Buffer.alloc(0)
        first.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
        const session = new AcousticEchoSession({
          helperPath: '/tmp/audio-aec', restartDelayMs: 20, referenceWaitMs: 0,
          onFrame: (processed) => delivered.push(Buffer.from(processed))
        })
        session.setActive(true)
        ready(first)
        const raw = pcm(601)
        session.pushMic(raw, timing(0))
        const header = Buffer.from(request.subarray(0, 16))
        if (fault === 'bad-magic') header.write('BAD!')
        if (fault === 'wrong-generation') header.writeUInt32LE(header.readUInt32LE(4) + 1, 4)
        if (fault === 'unknown-sequence') header.writeBigUInt64LE(999n, 8)
        const invalid = Buffer.concat([Buffer.from('JAO1'), header.subarray(4), pcm(1)])
        if (fault === 'bad-magic') invalid.write('BAD!')
        first.stdout.write(invalid)
        expect(delivered).toEqual([raw])
        expect(first.kill).toHaveBeenCalledWith('SIGTERM')
        first.stdout.write(invalid)
        expect(delivered).toEqual([raw])
        first.emit('close', 1, null)
        await vi.advanceTimersByTimeAsync(21)
        expect(spawnMock).toHaveBeenCalledTimes(2)
        session.stop()
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('duplicate sequenceは完了済みframeを再配信せず、次のpendingをraw exact-onceで戻し再起動する', async () => {
    vi.useFakeTimers()
    try {
      const first = fakeChild()
      const second = fakeChild()
      spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
      const delivered: Buffer[] = []
      let request = Buffer.alloc(0)
      first.stdin.on('data', (chunk: Buffer) => { request = Buffer.concat([request, chunk]) })
      const session = new AcousticEchoSession({
        helperPath: '/tmp/audio-aec', restartDelayMs: 20, referenceWaitMs: 0,
        onFrame: (processed) => delivered.push(Buffer.from(processed))
      })
      session.setActive(true)
      ready(first)
      session.pushMic(pcm(701), timing(0))
      const firstOutput = Buffer.concat([
        Buffer.from('JAO1'), request.subarray(4, 16), pcm(801)
      ])
      first.stdout.write(firstOutput)
      session.pushMic(pcm(702), timing(1))

      first.stdout.write(firstOutput)
      expect(delivered).toEqual([pcm(801), pcm(702)])
      expect(first.kill).toHaveBeenCalledWith('SIGTERM')
      first.stdout.write(firstOutput)
      expect(delivered).toEqual([pcm(801), pcm(702)])
      first.emit('close', 1, null)
      await vi.advanceTimersByTimeAsync(21)
      expect(spawnMock).toHaveBeenCalledTimes(2)
      session.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('S64 packaged audio-aec binary protocol', () => {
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
