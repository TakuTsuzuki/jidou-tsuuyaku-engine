import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { AudioOutputMixer } from '../src/main/audio/AudioOutputMixer'
import { AudioRouteCoordinator, type NinjaMicDescriptorTransport } from '../src/main/audio/AudioRouteCoordinator'
import {
  decodeNinjaMicHelperAckV1,
  encodeNinjaMicDescriptorV1,
  encodeNinjaMicHelperAckV1,
  NINJAMIC_ACK_BYTES_V1,
  NINJAMIC_DESCRIPTOR_BYTES_V1,
  type NinjaMicHelperAckV1
} from '../src/main/audio/NinjaMicHelperProtocolV1'
import { StreamingIntegerUpsamplerV1 } from '../src/main/audio/StreamingIntegerUpsamplerV1'

const zeroHash = '0'.repeat(64)
const readyAck = (descriptorSequence = 1n): NinjaMicHelperAckV1 => ({
  ackKind: 'route-ready', status: 'ready', error: 'none', helperGeneration: 1n,
  descriptorSequence, routeSequence: 1n, fullWriterToken: 99n, creditIndex: 0xffff,
  helperRenderChannels: 16, helperRenderFormat: 2, helperRenderSampleRateHz: 48_000,
  sourceFrameCount: 0, deviceFrameCount: 0, submittedFrameCount: 0,
  descriptorStartFrameCursor: 0n, descriptorSubmittedEndCursor: 0n,
  payloadSha256: zeroHash, observedCommittedFrameCounter: 0n
})

describe('P23 NinjaMicHelperProtocolV1 exact bytes', () => {
  it('owns caller samples synchronously and emits exact 32928-byte descriptor with both hashes', () => {
    const samples = new Float32Array([0.25, -0.5, 1])
    const frame = encodeNinjaMicDescriptorV1({
      kind: 'data', helperGeneration: 1n, descriptorSequence: 2n, routeSequence: 1n,
      fullWriterToken: 99n, creditIndex: 4, samples48kMono: samples
    })
    samples.fill(0)
    expect(frame).toHaveLength(NINJAMIC_DESCRIPTOR_BYTES_V1)
    expect(frame.toString('ascii', 0, 4)).toBe('NMRD')
    expect(frame.readUInt16LE(48)).toBe(4)
    expect(frame.readUInt32LE(64)).toBe(3)
    expect(frame.readFloatLE(160)).toBe(0.25)
    expect(frame.subarray(80, 112)).toEqual(createHash('sha256').update(frame.subarray(160, 172)).digest())
    const digestBytes = Buffer.from(frame)
    digestBytes.fill(0, 112, 144)
    expect(frame.subarray(112, 144)).toEqual(createHash('sha256').update(digestBytes).digest())
  })

  it('rejects exotic/shared/nonfinite samples before descriptor bytes exist', () => {
    expect(() => encodeNinjaMicDescriptorV1({
      kind: 'data', helperGeneration: 1n, descriptorSequence: 2n, routeSequence: 1n,
      fullWriterToken: 99n, creditIndex: 0, samples48kMono: Float32Array.from([Number.NaN])
    })).toThrow('invalid-sample')
    const shared = new Float32Array(new SharedArrayBuffer(4))
    expect(() => encodeNinjaMicDescriptorV1({
      kind: 'data', helperGeneration: 1n, descriptorSequence: 2n, routeSequence: 1n,
      fullWriterToken: 99n, creditIndex: 0, samples48kMono: shared
    })).toThrow('invalid-sample')
  })

  it('decodes exact 168-byte ACK and rejects one-byte/hash mutation', () => {
    const bytes = encodeNinjaMicHelperAckV1(readyAck())
    expect(bytes).toHaveLength(NINJAMIC_ACK_BYTES_V1)
    expect(decodeNinjaMicHelperAckV1(bytes)).toEqual(readyAck())
    const mutation = Buffer.from(bytes); mutation[56] ^= 1
    expect(() => decodeNinjaMicHelperAckV1(mutation)).toThrow('ack-hash-invalid')
    expect(() => decodeNinjaMicHelperAckV1(Buffer.concat([bytes, Buffer.from([0])]))).toThrow('ack-size-invalid')
  })
})

describe('P23 integer streaming resampler and five-credit mixer', () => {
  it('is chunk-boundary independent and a rejected sequence mutates no state', () => {
    const whole = new StreamingIntegerUpsamplerV1(24_000)
    const split = new StreamingIntegerUpsamplerV1(24_000)
    const expected = whole.push(1n, Float32Array.from([0, 0.5, -0.5, 1]))
    expect(() => split.push(2n, Float32Array.from([0]))).toThrow('source-sequence-invalid')
    const actual = Float32Array.from([
      ...split.push(1n, Float32Array.from([0, 0.5])),
      ...split.push(2n, Float32Array.from([-0.5, 1]))
    ])
    expect(actual).toEqual(expected)
  })

  it('admits exactly five DATA frames, makes sixth typed backpressure, then drains restored-positive', async () => {
    const deferred: Array<{ frame: Buffer; resolve(ack: NinjaMicHelperAckV1): void }> = []
    let cursor = 0n
    const transport: NinjaMicDescriptorTransport = {
      exchange: vi.fn(async (frame: Buffer): Promise<NinjaMicHelperAckV1> => {
        const kind = frame.readUInt16LE(6)
        const sequence = frame.readBigUInt64LE(24)
        if (kind === 1) return readyAck(sequence)
        if (kind === 3) return {
          ...readyAck(sequence), ackKind: 'drain-terminal', status: 'route-drained',
          descriptorStartFrameCursor: cursor, descriptorSubmittedEndCursor: cursor,
          observedCommittedFrameCounter: cursor
        }
        return await new Promise<NinjaMicHelperAckV1>((resolve) => deferred.push({ frame, resolve }))
      }),
      fence: vi.fn()
    }
    const mixer = new AudioOutputMixer(transport, 1n, 48_000)
    await mixer.openRoute(1n)
    const admitted = Array.from({ length: 5 }, (_value, index) =>
      mixer.submitSourceChunk(BigInt(index + 1), Float32Array.from([index / 10, index / 10])))
    await expect(mixer.submitSourceChunk(6n, Float32Array.from([1, 1])))
      .resolves.toEqual({ kind: 'backpressure', reason: 'credit-exhausted', retryable: true })
    for (const item of deferred) {
      const frames = item.frame.readUInt32LE(64)
      const start = cursor; cursor += BigInt(frames)
      item.resolve({
        ...readyAck(item.frame.readBigUInt64LE(24)), ackKind: 'data-terminal', status: 'data-submitted',
        creditIndex: item.frame.readUInt16LE(48), sourceFrameCount: frames, deviceFrameCount: frames,
        submittedFrameCount: frames, descriptorStartFrameCursor: start, descriptorSubmittedEndCursor: cursor,
        payloadSha256: item.frame.subarray(80, 112).toString('hex'), observedCommittedFrameCounter: cursor
      })
    }
    expect((await Promise.all(admitted)).every((value) => value.kind === 'sent')).toBe(true)
    await expect(mixer.sealAndDrain()).resolves.toEqual({
      kind: 'flushed', residualDescriptorSequences: [], finalObservedCommittedFrameCounter: cursor
    })
    await expect(mixer.submitSourceChunk(6n, Float32Array.from([1, 1])))
      .resolves.toEqual({ kind: 'closed', retryable: false })
  })

  it('uses canonical linear interpolation across chunks and emits the exact EOS tail', () => {
    const upsampler = new StreamingIntegerUpsamplerV1(24_000)
    expect([...upsampler.push(1n, Float32Array.from([0, 1]))]).toEqual([0, 0.5])
    expect([...upsampler.push(2n, Float32Array.from([0]))]).toEqual([1, 0.5])
    expect([...upsampler.finish(3n)]).toEqual([0, 0])
    expect(() => upsampler.finish(4n)).toThrow('source-ended')
  })
})

describe('P23 fixed-frame child transport', () => {
  it('serializes five writes without waiting for prior ACK and correlates the FIFO terminals', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough({ highWaterMark: NINJAMIC_DESCRIPTOR_BYTES_V1 * 6 }),
      stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn()
    })
    const transport = new AudioRouteCoordinator(child as never)
    const requests = Array.from({ length: 5 }, (_value, index) => encodeNinjaMicDescriptorV1({
      kind: 'open', helperGeneration: 1n, descriptorSequence: BigInt(index + 1), routeSequence: 1n
    }))
    const pending = requests.map((request) => transport.exchange(request, 1_000))
    const settled = expect(Promise.all(pending)).resolves.toEqual(
      requests.map((_request, index) => readyAck(BigInt(index + 1)))
    )
    for (let index = 0; index < 20 && child.stdin.readableLength < NINJAMIC_DESCRIPTOR_BYTES_V1 * 5; index++) {
      await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
    }
    expect(child.stdin.read()).toEqual(Buffer.concat(requests))
    child.stdout.write(Buffer.concat(requests.map((_request, index) =>
      encodeNinjaMicHelperAckV1(readyAck(BigInt(index + 1))))))
    await settled
  })

  it('reassembles partial ACK bytes and correlates one exact descriptor exchange', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn()
    })
    const transport = new AudioRouteCoordinator(child as never)
    const request = encodeNinjaMicDescriptorV1({ kind: 'open', helperGeneration: 1n, descriptorSequence: 1n, routeSequence: 1n })
    const result = transport.exchange(request, 100)
    await Promise.resolve()
    expect(child.stdin.read()).toEqual(request)
    const ack = encodeNinjaMicHelperAckV1(readyAck())
    child.stdout.write(ack.subarray(0, 31)); child.stdout.write(ack.subarray(31))
    await expect(result).resolves.toEqual(readyAck())
  })

  it('helper ACKが返らない場合はdeadlineでfenceし、次descriptorを受理しない', async () => {
    vi.useFakeTimers()
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn()
    })
    const transport = new AudioRouteCoordinator(child as never)
    const request = encodeNinjaMicDescriptorV1({ kind: 'open', helperGeneration: 1n, descriptorSequence: 1n, routeSequence: 1n })
    const result = transport.exchange(request, 10)
    const rejected = expect(result).rejects.toThrow('descriptor-ack-deadline')
    await Promise.resolve()
    expect(child.stdin.read()).toEqual(request)
    await vi.advanceTimersByTimeAsync(11)
    await rejected
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    await expect(transport.exchange(request, 10)).rejects.toThrow('route-fenced')
    vi.useRealTimers()
  })
})
