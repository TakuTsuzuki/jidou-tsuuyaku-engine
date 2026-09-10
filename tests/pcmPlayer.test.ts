import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn: spawnMock }))

import { PcmPlayer } from '../src/main/audio/pcmPlayer'
import {
  encodeNinjaMicHelperAckV1,
  NINJAMIC_DESCRIPTOR_BYTES_V1,
  type NinjaMicHelperAckV1
} from '../src/main/audio/NinjaMicHelperProtocolV1'
import {
  SPEAK_DECLICK_RAMP_MS,
  SPEAK_DUCK_HANGOVER_MS,
  SPEAK_REALTIME_PREROLL_MS,
  SPEAK_REALTIME_REPREROLL_MS,
  SPEAK_REBUFFER_AFTER_MS
} from '@shared/micRouting'

function fakeChild(highWaterMark?: number): EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
} {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(highWaterMark === undefined ? undefined : { highWaterMark }),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
}

/**
 * S33-4b PcmPlayer: audio-play --stream(mainネイティブ再生)のプロセス境界。
 * リング/プリロールの意味論はヘルパー(Swift)側にあり、ここはspawn引数・
 * stdinストリーム・stderrイベント(position/drained)の配線だけを検証する。
 */
describe('S33-4b PcmPlayer(audio-play --streamセッション)', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  it('raw再生の準備完了はspawnでなく実helperの成功通知から投影する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onReady = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onReady })
    player.start('NinjaMic 16ch')
    expect(onReady).not.toHaveBeenCalled()
    child.stderr.write('{"ok":true,"device":"NinjaMic 16ch","inputRate":24000}')
    expect(onReady).not.toHaveBeenCalled()
    child.stderr.write('\n')
    expect(onReady).toHaveBeenCalledOnce()
    player.abort()
  })

  it('abortした旧helperのcloseで遅着した準備通知を新helperへ流用しない', () => {
    const old = fakeChild()
    const current = fakeChild()
    spawnMock.mockReturnValueOnce(old).mockReturnValueOnce(current)
    const onReady = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onReady })
    player.start('NinjaMic 16ch')
    old.stderr.write('{"ok":true,"device":"NinjaMic 16ch","inputRate":24000}')
    player.start('NinjaMic 16ch')
    old.emit('close', 0, null)
    expect(onReady).not.toHaveBeenCalled()
    current.stderr.write('{"ok":true,"device":"NinjaMic 16ch","inputRate":24000}\n')
    expect(onReady).toHaveBeenCalledOnce()
    player.abort()
  })

  it('CORE-4 T116: 入力rateと厳密UID指定をaudio-playへ渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({
      helperPath: '/tmp/audio-play',
      inputRate: 24_000,
      fixedDescriptorBridge: false,
      deviceUidForName: (name) => name === 'NinjaMic 16ch' ? 'uid-ninja' : null
    })

    player.start('NinjaMic 16ch')

    const args = spawnMock.mock.calls[0][1] as string[]
    expect(args.slice(0, 8)).toEqual([
      '--stream',
      'NinjaMic 16ch',
      '24000',
      String(SPEAK_REALTIME_PREROLL_MS),
      String(SPEAK_REALTIME_REPREROLL_MS),
      String(SPEAK_REBUFFER_AFTER_MS),
      String(SPEAK_DECLICK_RAMP_MS),
      String(SPEAK_DUCK_HANGOVER_MS)
    ])
    expect(args.slice(8, 14)).toEqual([
      '--helper-generation', expect.stringMatching(/^[1-9]\d*$/u),
      '--route-sequence', expect.stringMatching(/^[1-9]\d*$/u),
      '--descriptor-sequence', expect.stringMatching(/^[1-9]\d*$/u)
    ])
    expect(args.slice(14)).toEqual([
      '--device-uid',
      'uid-ninja'
    ])
    player.abort()
  })

  it('--stream引数(デバイス/入力レート/プリロール系ms)でspawnし、writeをstdinへ流す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, fixedDescriptorBridge: false })

    player.start('NinjaMic 16ch')
    expect(spawnMock).toHaveBeenCalledWith('/tmp/audio-play', expect.arrayContaining([
        '--stream',
        'NinjaMic 16ch',
        '24000',
        String(SPEAK_REALTIME_PREROLL_MS),
        String(SPEAK_REALTIME_REPREROLL_MS),
        String(SPEAK_REBUFFER_AFTER_MS),
        String(SPEAK_DECLICK_RAMP_MS),
        String(SPEAK_DUCK_HANGOVER_MS),
        '--helper-generation', '--route-sequence', '--descriptor-sequence'
      ]), { stdio: ['pipe', 'pipe', 'pipe'] })

    const frame = new Int16Array([1, -1, 2, -2])
    expect(player.write(frame.buffer as ArrayBuffer)).toEqual({ kind: 'admitted', backpressured: false })
    expect(child.stdin.read()).toEqual(Buffer.from(frame.buffer))
    expect(player.isRunning()).toBe(true)
  })

  it('通常NinjaMicはraw PCMをそのまま送信し、drainからnmwr成功を捏造しない', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onDrained = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onDrained })
    try {
      player.start('NinjaMic 16ch')
      expect(spawnMock.mock.calls[0][1]).not.toContain('--descriptor-protocol-v1')
      const pcm = Buffer.from([1, 0, 2, 0, 3, 0])
      expect(player.write(pcm)).toEqual({ kind: 'admitted', backpressured: false })
      expect(child.stdin.read()).toEqual(pcm)
      player.end()
      child.stderr.write('{"event":"drained","playedFrames":3}\n')
      expect(onDrained).toHaveBeenCalledExactlyOnceWith({ playedFrames: 3 })
    } finally {
      player.abort()
    }
  })

  it('explicit fixed NinjaMic path consumes exact NMRD/NMAK bytes and never downgrades to raw PCM stdin', async () => {
    const child = fakeChild(NINJAMIC_DESCRIPTOR_BYTES_V1 * 6)
    spawnMock.mockReturnValue(child)
    const drained = vi.fn()
    const onReady = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onDrained: drained, onReady, fixedDescriptorBridge: true })
    const readFrame = async (): Promise<Buffer> => {
      for (let turn = 0; turn < 30; turn++) {
        const bytes = child.stdin.read(NINJAMIC_DESCRIPTOR_BYTES_V1) as Buffer | null
        if (bytes) return bytes
        await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
      }
      throw new Error('descriptor-not-written')
    }
    const ack = (
      frame: Buffer,
      kind: NinjaMicHelperAckV1['ackKind'],
      cursor: bigint,
      observedCommittedFrameCounter = cursor
    ): Buffer => {
      const data = frame.readUInt16LE(6) === 2
      const count = data ? frame.readUInt32LE(64) : 0
      const start = data ? cursor - BigInt(count) : cursor
      return encodeNinjaMicHelperAckV1({
        ackKind: kind,
        status: kind === 'route-ready' ? 'ready' : kind === 'data-terminal' ? 'data-submitted' : 'route-drained',
        error: 'none', helperGeneration: frame.readBigUInt64LE(16),
        descriptorSequence: frame.readBigUInt64LE(24), routeSequence: frame.readBigUInt64LE(32),
        fullWriterToken: 99n, creditIndex: data ? frame.readUInt16LE(48) : 0xffff,
        helperRenderChannels: 16, helperRenderFormat: 2, helperRenderSampleRateHz: 48_000,
        sourceFrameCount: count, deviceFrameCount: count, submittedFrameCount: count,
        descriptorStartFrameCursor: start, descriptorSubmittedEndCursor: cursor,
        payloadSha256: data ? frame.subarray(80, 112).toString('hex') : '0'.repeat(64),
        observedCommittedFrameCounter
      })
    }

    player.start('NinjaMic 16ch')
    expect((spawnMock.mock.calls[0][1] as string[])).toContain('--descriptor-protocol-v1')
    const open = await readFrame()
    expect(open.toString('ascii', 0, 4)).toBe('NMRD')
    expect(open.readUInt16LE(6)).toBe(1)
    child.stderr.write('{"ok":true,"device":"NinjaMic 16ch","inputRate":24000}\n')
    expect(onReady).not.toHaveBeenCalled()
    child.stdout.write(ack(open, 'route-ready', 0n))
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
    expect(onReady).toHaveBeenCalledOnce()

    expect(player.write(Buffer.from(new Int16Array([0, 100, 200, 300]).buffer))).toMatchObject({ kind: 'admitted' })
    const data = await readFrame()
    expect(data.readUInt16LE(6)).toBe(2)
    expect(data).toHaveLength(NINJAMIC_DESCRIPTOR_BYTES_V1)
    const cursor1 = BigInt(data.readUInt32LE(64))
    child.stdout.write(ack(data, 'data-terminal', cursor1))
    player.end()
    const tail = await readFrame()
    const cursor2 = cursor1 + BigInt(tail.readUInt32LE(64))
    child.stdout.write(ack(tail, 'data-terminal', cursor2))
    const drain = await readFrame()
    expect(drain.readUInt16LE(6)).toBe(3)
    const args = spawnMock.mock.calls[0][1] as string[]
    const arg = (name: string): bigint => BigInt(args[args.indexOf(name) + 1])
    const descriptorPayload = (frame: Buffer): Buffer => {
      const byteCount = frame.readUInt32LE(64) * Float32Array.BYTES_PER_ELEMENT
      return frame.subarray(160, 160 + byteCount)
    }
    const exactPayload = Buffer.concat([descriptorPayload(data), descriptorPayload(tail)])
    const receipt = Buffer.alloc(112)
    receipt.writeUInt32LE(2, 0); receipt.writeUInt32LE(112, 4)
    receipt.writeUInt32LE(7, 8); receipt.writeUInt32LE(9, 12); receipt.writeInt32LE(1234, 16)
    receipt.writeBigUInt64LE(arg('--helper-generation'), 24)
    receipt.writeBigUInt64LE(arg('--route-sequence'), 32)
    receipt.writeBigUInt64LE(arg('--descriptor-sequence'), 40)
    receipt.writeBigUInt64LE(100n, 48); receipt.writeBigUInt64LE(100n + cursor2, 56)
    receipt.writeBigUInt64LE(100n + cursor2, 64); receipt.writeBigUInt64LE(BigInt(exactPayload.byteLength), 72)
    receipt.set(createHash('sha256').update(exactPayload).digest(), 80)
    child.stderr.write('{"event":"descriptor-begin","ownerClientId":7,"ownerGeneration":9,"ownerProcessId":1234,"descriptorStartFrameCursor":"100"}\n')
    child.stderr.write(`${JSON.stringify({ event: 'write-receipt-v2', bytesBase64: receipt.toString('base64') })}\n`)
    child.stdout.write(ack(drain, 'drain-terminal', cursor2))
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
    expect(drained).toHaveBeenCalledWith({
      playedFrames: 0,
      ninjaMicWrite: { kind: 'payload-committed', receipt: expect.objectContaining({
        payloadByteCount: BigInt(exactPayload.byteLength),
        payloadSha256: createHash('sha256').update(exactPayload).digest('hex')
      }) }
    })
  })

  it('explicit fixed bridgeはrouted:falseのDATA counter proofをdrained成功へ代用しない', async () => {
    const child = fakeChild(NINJAMIC_DESCRIPTOR_BYTES_V1 * 6)
    spawnMock.mockReturnValue(child)
    const drained = vi.fn()
    const onError = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 48_000, onDrained: drained, onError, fixedDescriptorBridge: true })
    const readFrame = async (): Promise<Buffer> => {
      for (let turn = 0; turn < 30; turn++) {
        const bytes = child.stdin.read(NINJAMIC_DESCRIPTOR_BYTES_V1) as Buffer | null
        if (bytes) return bytes
        await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
      }
      throw new Error('descriptor-not-written')
    }
    const terminal = (frame: Buffer, observed: bigint): Buffer => {
      const count = frame.readUInt32LE(64)
      return encodeNinjaMicHelperAckV1({
        ackKind: 'data-terminal', status: 'data-submitted', error: 'none',
        helperGeneration: frame.readBigUInt64LE(16), descriptorSequence: frame.readBigUInt64LE(24),
        routeSequence: frame.readBigUInt64LE(32), fullWriterToken: 99n,
        creditIndex: frame.readUInt16LE(48), helperRenderChannels: 16,
        helperRenderFormat: 2, helperRenderSampleRateHz: 48_000,
        sourceFrameCount: count, deviceFrameCount: count, submittedFrameCount: count,
        descriptorStartFrameCursor: 0n, descriptorSubmittedEndCursor: BigInt(count),
        payloadSha256: frame.subarray(80, 112).toString('hex'),
        observedCommittedFrameCounter: observed
      })
    }

    player.start('NinjaMic 16ch')
    const open = await readFrame()
    child.stdout.write(encodeNinjaMicHelperAckV1({
      ackKind: 'route-ready', status: 'ready', error: 'none',
      helperGeneration: open.readBigUInt64LE(16), descriptorSequence: open.readBigUInt64LE(24),
      routeSequence: open.readBigUInt64LE(32), fullWriterToken: 99n, creditIndex: 0xffff,
      helperRenderChannels: 16, helperRenderFormat: 2, helperRenderSampleRateHz: 48_000,
      sourceFrameCount: 0, deviceFrameCount: 0, submittedFrameCount: 0,
      descriptorStartFrameCursor: 0n, descriptorSubmittedEndCursor: 0n,
      payloadSha256: '0'.repeat(64), observedCommittedFrameCounter: 0n
    }))
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
    expect(player.write(Buffer.from(new Int16Array([1, 2]).buffer))).toMatchObject({ kind: 'admitted' })
    const data = await readFrame()
    child.stdout.write(terminal(data, 0n))
    await new Promise<void>((resolveTurn) => setImmediate(resolveTurn))
    expect(onError).toHaveBeenCalledWith('fixed-bridge-unproven-route')
    expect(drained).not.toHaveBeenCalled()
  })

  it('stdin backpressure中は追加byteを書かず、drain後だけ受理を再開する', () => {
    const child = fakeChild(1)
    spawnMock.mockReturnValue(child)
    const onWritable = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onWritable, fixedDescriptorBridge: false })
    player.start('NinjaMic 16ch')

    const first = Buffer.from([1, 2, 3, 4])
    expect(player.write(first)).toEqual({ kind: 'admitted', backpressured: true })
    expect(player.write(Buffer.from([5, 6]))).toEqual({ kind: 'backpressure' })
    expect(child.stdin.read()).toEqual(first)

    if (onWritable.mock.calls.length === 0) child.stdin.emit('drain')
    expect(onWritable).toHaveBeenCalledOnce()
    expect(player.write(Buffer.from([7, 8]))).toEqual({ kind: 'admitted', backpressured: true })
    player.abort()
  })

  it('stderrのposition/drainedイベントをコールバックへ配る(分断行も再結合)', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const positions: Array<{ playedFrames: number; playing: boolean; underruns: number; rebuffers: number }> = []
    const drained = vi.fn()
    const player = new PcmPlayer({
      helperPath: '/tmp/audio-play',
      inputRate: 24_000,
      fixedDescriptorBridge: false,
      onPosition: (p) => positions.push(p),
      onDrained: drained
    })
    player.start('NinjaMic 16ch')

    child.stderr.write('{"ok":true,"device":"NinjaMic 16ch","inputRate":24000}\n')
    child.stderr.write('{"event":"position","playedFrames":6144,"playing":true,"und')
    child.stderr.write('erruns":1,"rebuffers":2}\n')
    child.stderr.write('{"event":"drained","playedFrames":12000}\n')

    expect(positions).toEqual([{ playedFrames: 6_144, playing: true, underruns: 1, rebuffers: 2 }])
    expect(drained).toHaveBeenCalledWith({ playedFrames: 12_000 })
  })

  it('production helperのnмwd BEGIN identityとnmwr raw bytesをNode側payload SHA/lengthにexact correlationする', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const drained = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onDrained: drained, fixedDescriptorBridge: false })
    player.start('NinjaMic 16ch')
    const args = spawnMock.mock.calls[0][1] as string[]
    const arg = (name: string): bigint => BigInt(args[args.indexOf(name) + 1])
    const payload = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])
    player.write(payload)
    player.end()

    const receipt = Buffer.alloc(112)
    receipt.writeUInt32LE(2, 0); receipt.writeUInt32LE(112, 4)
    receipt.writeUInt32LE(7, 8); receipt.writeUInt32LE(9, 12); receipt.writeInt32LE(1234, 16)
    receipt.writeBigUInt64LE(arg('--helper-generation'), 24)
    receipt.writeBigUInt64LE(arg('--route-sequence'), 32)
    receipt.writeBigUInt64LE(arg('--descriptor-sequence'), 40)
    receipt.writeBigUInt64LE(100n, 48); receipt.writeBigUInt64LE(580n, 56)
    receipt.writeBigUInt64LE(580n, 64); receipt.writeBigUInt64LE(BigInt(payload.byteLength), 72)
    receipt.set(createHash('sha256').update(payload).digest(), 80)
    child.stderr.write('{"event":"descriptor-begin","ownerClientId":7,"ownerGeneration":9,"ownerProcessId":1234,"descriptorStartFrameCursor":"100"}\n')
    child.stderr.write(`${JSON.stringify({ event: 'write-receipt-v2', bytesBase64: receipt.toString('base64') })}\n`)
    child.stderr.write('{"event":"drained","playedFrames":4}\n')

    expect(drained).toHaveBeenCalledWith({
      playedFrames: 4,
      ninjaMicWrite: { kind: 'payload-committed', receipt: expect.objectContaining({
        descriptorStartFrameCursor: 100n, descriptorEndFrameCursor: 580n,
        payloadByteCount: 8n
      }) }
    })
  })

  it('end()はstdinを閉じるだけ(graceful drain)、abort()はSIGTERMで即停止する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, fixedDescriptorBridge: false })
    player.start('NinjaMic 16ch')

    player.end()
    expect(child.kill).not.toHaveBeenCalled()
    expect(child.stdin.writableEnded).toBe(true)

    // drain待ちの間もrunning扱い(遅延chunkはend後に受けない=呼び出し側のガード)
    expect(player.write(new ArrayBuffer(2))).toEqual({ kind: 'closed' })

    player.abort()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(player.isRunning()).toBe(false)
  })

  it('drained後のcloseはonExitを出さず、予期しないcloseだけをonExitへ通知する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onExit = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onExit, fixedDescriptorBridge: false })
    player.start('NinjaMic 16ch')

    child.stderr.write('{"event":"drained","playedFrames":100}\n')
    child.emit('close', 0, null)
    expect(onExit).not.toHaveBeenCalled()

    // 2本目: クラッシュ(drainedなしのclose)はonExit
    const child2 = fakeChild()
    spawnMock.mockReturnValue(child2)
    player.start('NinjaMic 16ch')
    child2.emit('close', 1, null)
    expect(onExit).toHaveBeenCalledWith({ reason: 'exit code 1' })
    expect(player.isRunning()).toBe(false)
  })

  it('起動失敗JSON({"ok":false})をonErrorへ通知する(仮想マイク不在等)', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onError = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onError, fixedDescriptorBridge: false })
    player.start('NoSuchDevice')

    child.stderr.write('{"ok":false,"error":"device not found: NoSuchDevice"}\n')
    expect(onError).toHaveBeenCalledWith('device not found: NoSuchDevice')
  })

  it('TTS用: prerollMs=0と任意入力レートを引数へ反映する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({
      helperPath: '/tmp/audio-play',
      inputRate: 22_050,
      prerollMs: 0,
      fixedDescriptorBridge: false
    })
    player.start('NinjaMic 16ch')
    const args = spawnMock.mock.calls[0][1] as string[]
    expect(args[2]).toBe('22050')
    expect(args[3]).toBe('0')
  })

  it('S56: remote AudioServerPlugIn境界ではnmws/nmwd/nmwr raw payloadをCFDataで運ぶ', () => {
    const helper = readFileSync(resolve('scripts/audio-play.swift'), 'utf8')
    const diagnostics = readFileSync(resolve('scripts/ninjamic-diagnostics.swift'), 'utf8')
    for (const source of [helper, diagnostics]) {
      expect(source).toContain('MemoryLayout<CFPropertyList?>.size')
      expect(source).toContain('value as? Data')
    }
    expect(helper).toContain('data as CFData')
    expect(helper).not.toContain('UInt32(data.count), bytes.baseAddress!')
  })

  it('native helperはzero-only probe→nmws/PID validation→route-readyの順でbindする', () => {
    const helper = readFileSync(resolve('scripts/audio-play.swift'), 'utf8')
    // Driver ownership is verified through its SDK harness and real HAL tests.
    // A comment in another checkout cannot establish callback semantics.
    const callbackGate = helper.indexOf('if validatedFullToken.load() == 0')
    const zeroFill = helper.indexOf('memset(data, 0', callbackGate)
    const userPull = helper.indexOf('state.pull(', callbackGate)
    const startIo = helper.indexOf('try engine.start()')
    const probeWait = helper.indexOf('while zeroProbeObserved.load() == 0', startIo)
    const descriptorBegin = helper.indexOf('beginNinjaMicDescriptor(', probeWait)
    const pidValidation = helper.indexOf('writerToken.processId == getpid()', descriptorBegin)
    const tokenPublish = helper.indexOf('validatedFullToken.store', pidValidation)
    const routeReady = helper.indexOf('fixedAck(kind: 1, status: 1', tokenPublish)
    const fixedIngressStart = helper.indexOf('private func runFixedDescriptorIngress')
    const fixedIngressEnd = helper.indexOf('func runStreamMode', fixedIngressStart)
    const fixedIngress = helper.slice(fixedIngressStart, fixedIngressEnd)
    const descriptorFinalize = fixedIngress.indexOf('receipt = try finalizeNinjaMicDescriptor(')
    const receiptEmit = fixedIngress.indexOf('"event": "write-receipt-v2"', descriptorFinalize)
    expect([callbackGate, zeroFill, userPull, startIo, probeWait, descriptorBegin, pidValidation, tokenPublish, routeReady,
      descriptorFinalize, receiptEmit]
      .every((index) => index >= 0)).toBe(true)
    expect(zeroFill).toBeLessThan(userPull)
    expect(startIo).toBeLessThan(probeWait)
    expect(probeWait).toBeLessThan(descriptorBegin)
    expect(descriptorBegin).toBeLessThan(pidValidation)
    expect(pidValidation).toBeLessThan(tokenPublish)
    expect(tokenPublish).toBeLessThan(routeReady)

    const helperBootstrapOrderHolds = (helperSource: string): boolean => {
      const gate = helperSource.indexOf('if validatedFullToken.load() == 0')
      const zero = helperSource.indexOf('memset(data, 0', gate)
      const pull = helperSource.indexOf('state.pull(', gate)
      const start = helperSource.indexOf('try engine.start()')
      const wait = helperSource.indexOf('while zeroProbeObserved.load() == 0', start)
      const begin = helperSource.indexOf('beginNinjaMicDescriptor(', wait)
      const validatePid = helperSource.indexOf('writerToken.processId == getpid()', begin)
      const publish = helperSource.indexOf('validatedFullToken.store', validatePid)
      const ready = helperSource.indexOf('fixedAck(kind: 1, status: 1', publish)
      const fixedStart = helperSource.indexOf('private func runFixedDescriptorIngress')
      const fixedEnd = helperSource.indexOf('func runStreamMode', fixedStart)
      const fixedBlock = helperSource.slice(fixedStart, fixedEnd)
      const finalize = fixedBlock.indexOf('receipt = try finalizeNinjaMicDescriptor(')
      const receipt = fixedBlock.indexOf('"event": "write-receipt-v2"', finalize)
      return [gate, zero, pull, start, wait, begin, validatePid, publish, ready, finalize, receipt]
        .every((index) => index >= 0) && zero < pull && start < wait && wait < begin &&
        begin < validatePid && validatePid < publish && publish < ready && finalize < receipt
    }
    expect(helperBootstrapOrderHolds(helper)).toBe(true)
    expect(helperBootstrapOrderHolds(helper.replace('memset(data, 0', 'removedZeroFill('))).toBe(false)
    expect(helperBootstrapOrderHolds(helper.replace('try beginNinjaMicDescriptor(', 'try removedNmwdBegin('))).toBe(false)
    expect(helperBootstrapOrderHolds(helper.replace('receipt = try finalizeNinjaMicDescriptor(', 'receipt = try removedNmwdFinalize('))).toBe(false)
  })
})
