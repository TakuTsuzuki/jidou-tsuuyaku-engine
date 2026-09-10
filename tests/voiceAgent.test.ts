import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn: spawnMock }))

import {
  VoiceAgent,
  VOICE_AGENT_FRAME_BYTES,
  VOICE_AGENT_OUTPUT_STALL_MS
} from '../src/main/speak/voiceAgent'

function fakeChild(): EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
} {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn()
  })
}

describe('S17-2 VoiceAgent', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('CORE-4 T116: UID・24kHz・480サンプルを省略せずaudio-feedへ渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const agent = new VoiceAgent({
      helperPath: '/tmp/audio-feed',
      deviceUidForName: (name) => name === 'Built-in Microphone' ? 'uid-built-in' : null
    })

    agent.start('Built-in Microphone', { sendAudio24: vi.fn(), close: vi.fn() })

    expect(spawnMock).toHaveBeenCalledWith(
      '/tmp/audio-feed',
      ['Built-in Microphone', '1', '0', '0', '24000', '480', '--device-uid', 'uid-built-in'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    agent.stop()
  })

  it('stdoutが480サンプル境界を跨いで分断されても再結合してsendAudio24へ素通しする', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const sent: Buffer[] = []
    const session = {
      sendAudio24: vi.fn((frame: ArrayBuffer) => sent.push(Buffer.from(frame))),
      close: vi.fn()
    }
    const onChunkSent = vi.fn()
    const agent = new VoiceAgent({
      helperPath: '/tmp/audio-feed',
      inputGain: 1,
      inputGate: 0,
      onChunkSent
    })

    agent.start('Built-in Microphone', session)
    const source = Buffer.alloc(VOICE_AGENT_FRAME_BYTES * 2 + 17)
    for (let i = 0; i < source.length; i++) source[i] = i % 251

    child.stdout.write(source.subarray(0, 311))
    child.stdout.write(source.subarray(311, 1_207))
    child.stdout.write(source.subarray(1_207))

    expect(spawnMock).toHaveBeenCalledWith(
      '/tmp/audio-feed',
      // 第4引数=S28-1のAEC、続くrate/chunkはT116で省略禁止
      ['Built-in Microphone', '1', '0', '0', '24000', '480'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    expect(sent).toHaveLength(2)
    expect(sent[0]).toEqual(source.subarray(0, VOICE_AGENT_FRAME_BYTES))
    expect(sent[1]).toEqual(
      source.subarray(VOICE_AGENT_FRAME_BYTES, VOICE_AGENT_FRAME_BYTES * 2)
    )
    expect(onChunkSent).toHaveBeenCalledTimes(2)

    agent.stop()
    agent.stop()
    expect(child.kill).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('S60/CORE-2 reports packet RMS before sending unchanged silent and voiced PCM', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const levels: number[] = []
    const sent: Buffer[] = []
    const agent = new VoiceAgent({
      helperPath: '/tmp/audio-feed',
      onInputLevel: (rms) => levels.push(rms)
    })
    const source = Buffer.alloc(VOICE_AGENT_FRAME_BYTES * 2)
    for (let offset = VOICE_AGENT_FRAME_BYTES; offset < source.length; offset += 2) {
      source.writeInt16LE(offset % 4 === 0 ? 2400 : -2400, offset)
    }
    agent.start('Built-in Microphone', {
      sendAudio24: (audio) => {
        expect(levels).toHaveLength(sent.length + 1)
        sent.push(Buffer.from(audio))
      },
      close: vi.fn()
    })
    try {
      child.stdout.write(source.subarray(0, 311))
      expect(levels).toEqual([])
      child.stdout.write(source.subarray(311))
      expect(levels).toEqual([0, 2400])
      expect(Buffer.concat(sent)).toEqual(source)
    } finally { agent.stop() }
  })

  it('S60 reports no level from a replaced child or after stop', () => {
    const oldChild = fakeChild()
    const currentChild = fakeChild()
    spawnMock.mockReturnValueOnce(oldChild).mockReturnValueOnce(currentChild)
    const onInputLevel = vi.fn()
    const sendAudio24 = vi.fn()
    const agent = new VoiceAgent({ helperPath: '/tmp/audio-feed', onInputLevel })
    const frame = Buffer.alloc(VOICE_AGENT_FRAME_BYTES)
    agent.start('Built-in Microphone', { sendAudio24, close: vi.fn() })
    agent.start('Built-in Microphone', { sendAudio24, close: vi.fn() })
    try {
      oldChild.stdout.write(frame)
      expect(onInputLevel).not.toHaveBeenCalled()
      currentChild.stdout.write(frame)
      expect(onInputLevel).toHaveBeenCalledExactlyOnceWith(0)
      agent.stop()
      oldChild.stdout.write(frame)
      currentChild.stdout.write(frame)
      expect(onInputLevel).toHaveBeenCalledOnce()
      expect(sendAudio24).toHaveBeenCalledOnce()
    } finally { agent.stop() }
  })

  it('CORE-2 a failing level observer cannot interrupt PCM delivery or chunk accounting', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onInputLevel = vi.fn(() => { throw new Error('synthetic observer failure') })
    const onChunkSent = vi.fn()
    const sent: Buffer[] = []
    const agent = new VoiceAgent({ helperPath: '/tmp/audio-feed', onInputLevel, onChunkSent })
    const source = Buffer.alloc(VOICE_AGENT_FRAME_BYTES * 2, 17)
    agent.start('Built-in Microphone', {
      sendAudio24: (audio) => sent.push(Buffer.from(audio)), close: vi.fn()
    })
    try {
      expect(() => child.stdout.write(source)).not.toThrow()
      expect(onInputLevel).toHaveBeenCalledTimes(2)
      expect(onChunkSent).toHaveBeenCalledTimes(2)
      expect(Buffer.concat(sent)).toEqual(source)
    } finally { agent.stop() }
  })

  it('ヘルパーの異常終了を通知し1秒後に再起動する', async () => {
    vi.useFakeTimers()
    const first = fakeChild()
    const second = fakeChild()
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
    const onError = vi.fn()
    const session = { sendAudio24: vi.fn(), close: vi.fn() }
    const agent = new VoiceAgent({ helperPath: '/tmp/audio-feed', onError })

    agent.start('Built-in Microphone', session)
    first.emit('close', 1, null)

    expect(onError).toHaveBeenCalledWith(expect.stringContaining('exit code 1'))
    await vi.advanceTimersByTimeAsync(999)
    expect(spawnMock).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(spawnMock).toHaveBeenCalledTimes(2)

    agent.stop()
    expect(second.kill).toHaveBeenCalledWith('SIGTERM')
    expect(session.close).toHaveBeenCalledOnce()
  })

  it('exitしないaudio-feedの無出力ハングを期限でkillし再起動する', async () => {
    vi.useFakeTimers()
    const first = fakeChild()
    const second = fakeChild()
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
    const onError = vi.fn()
    const session = { sendAudio24: vi.fn(), close: vi.fn() }
    const agent = new VoiceAgent({ helperPath: '/tmp/audio-feed', onError })

    agent.start('Built-in Microphone', session)
    await vi.advanceTimersByTimeAsync(VOICE_AGENT_OUTPUT_STALL_MS - 1)
    expect(first.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(first.kill).toHaveBeenCalledWith('SIGTERM')
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('無出力'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(spawnMock).toHaveBeenCalledTimes(2)

    agent.stop()
  })
})
