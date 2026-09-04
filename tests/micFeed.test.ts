import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn: spawnMock }))

import { MicFeed, MIC_FEED_CHUNK_FRAMES, MIC_FEED_OUTPUT_RATE } from '../src/main/audio/micFeed'

const FRAME_BYTES = MIC_FEED_CHUNK_FRAMES * 2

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

/**
 * S33-4a: MicFeed = audio-feedの取込枝(48kHz/50msチャンク)をmainが所有する。
 * VoiceAgent(S17-2)との違い: フレーム尺と送り先(コールバック)に加え、
 * **再起動を内蔵しない**(デバイス再解決を伴うためMicSessionControllerが所有する)。
 */
describe('S33-4a MicFeed(audio-feed取込セッション)', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  it('CORE-4 T116: rate・chunkと厳密UID指定をaudio-feedへ渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const feed = new MicFeed({
      helperPath: '/tmp/audio-feed',
      deviceUidForName: (name) => name === 'NinjaMic 16ch' ? 'uid-ninja' : null,
      onFrame: () => {}
    })

    feed.start('NinjaMic 16ch')

    expect(spawnMock).toHaveBeenCalledWith(
      '/tmp/audio-feed',
      [
        'NinjaMic 16ch',
        '1',
        '0',
        '0',
        String(MIC_FEED_OUTPUT_RATE),
        String(MIC_FEED_CHUNK_FRAMES),
        '--device-uid',
        'uid-ninja'
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    feed.stop()
  })

  it('48kHz/2400サンプル引数でspawnし、stdoutの分断を再結合してonFrameへ渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const frames: Buffer[] = []
    const timings: Array<{ sequence: number; audioTimeMs: number; discontinuity: boolean }> = []
    const feed = new MicFeed({
      helperPath: '/tmp/audio-feed',
      onFrame: (f, timing) => {
        frames.push(Buffer.from(f))
        timings.push(timing)
      }
    })

    feed.start('MacBook Pro Microphone')
    expect(spawnMock).toHaveBeenCalledWith(
      '/tmp/audio-feed',
      [
        'MacBook Pro Microphone',
        '1',
        '0',
        '0',
        String(MIC_FEED_OUTPUT_RATE),
        String(MIC_FEED_CHUNK_FRAMES)
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )

    const source = Buffer.alloc(FRAME_BYTES * 2 + 33)
    for (let i = 0; i < source.length; i++) source[i] = i % 249
    child.stdout.write(source.subarray(0, 1_001))
    child.stdout.write(source.subarray(1_001, FRAME_BYTES + 5))
    child.stdout.write(source.subarray(FRAME_BYTES + 5))

    expect(frames).toHaveLength(2)
    expect(frames[0]).toEqual(source.subarray(0, FRAME_BYTES))
    expect(frames[1]).toEqual(source.subarray(FRAME_BYTES, FRAME_BYTES * 2))
    expect(timings.map(({ sequence, discontinuity }) => ({ sequence, discontinuity }))).toEqual([
      { sequence: 0, discontinuity: true },
      { sequence: 1, discontinuity: false }
    ])
    expect(timings[1].audioTimeMs - timings[0].audioTimeMs).toBeCloseTo(50, 6)

    feed.stop()
    feed.stop() // 冪等
    expect(child.kill).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(feed.isRunning()).toBe(false)
  })

  it('S28-1/JIDO_CAPTURE_EC: voiceProcessing指定でVPIOフラグ=1を渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const feed = new MicFeed({ helperPath: '/tmp/audio-feed', onFrame: () => {} })
    feed.start('Mic', true)
    expect(spawnMock.mock.calls[0][1][3]).toBe('1')
    feed.stop()
  })

  it('stop()以外の終了はonExitへ通知する(再起動判断は所有者=Controller)', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onExit = vi.fn()
    const feed = new MicFeed({ helperPath: '/tmp/audio-feed', onFrame: () => {}, onExit })
    feed.start('Mic')
    child.emit('close', 1, null)
    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit.mock.calls[0][0].reason).toContain('exit code 1')
    expect(feed.isRunning()).toBe(false)
  })

  it('stop()による終了ではonExitを発火しない(意図した停止を異常扱いしない)', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onExit = vi.fn()
    const feed = new MicFeed({ helperPath: '/tmp/audio-feed', onFrame: () => {}, onExit })
    feed.start('Mic')
    feed.stop()
    child.emit('close', null, 'SIGTERM')
    expect(onExit).not.toHaveBeenCalled()
  })

  it('ヘルパーのok:false応答はonErrorへ通知する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onError = vi.fn()
    const feed = new MicFeed({ helperPath: '/tmp/audio-feed', onFrame: () => {}, onError })
    feed.start('Mic')
    child.stderr.write('{"ok":false,"error":"device not found: Mic"}\n')
    expect(onError).toHaveBeenCalledWith('device not found: Mic')
    feed.stop()
  })

  it('ヘルパーのok:trueだけではreadyにせず、最初の完全PCM frameで一度だけ通知する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onReady = vi.fn()
    const feed = new MicFeed({ helperPath: '/tmp/audio-feed', onFrame: () => {}, onReady })
    feed.start('Mic')
    child.stderr.write('{"ok":true,"device":"Mic","sampleRate":48000}\n')
    expect(onReady).not.toHaveBeenCalled()
    child.stdout.write(Buffer.alloc(FRAME_BYTES))
    expect(onReady).toHaveBeenCalledOnce()
    child.stdout.write(Buffer.alloc(FRAME_BYTES))
    expect(onReady).toHaveBeenCalledOnce()
    feed.stop()
  })

  it('status後も最初のPCM frameが来なければ有界時間で終了しfalse-readyにしない', async () => {
    vi.useFakeTimers()
    try {
      const child = fakeChild()
      spawnMock.mockReturnValue(child)
      const onReady = vi.fn()
      const onError = vi.fn()
      const onExit = vi.fn()
      const feed = new MicFeed({
        helperPath: '/tmp/audio-feed',
        onFrame: () => {},
        onReady,
        onError,
        onExit,
        firstFrameTimeoutMs: 50
      })
      feed.start('Mic', true)
      child.stderr.write('{"ok":true,"device":"Mic","voiceProcessing":true}\n')
      await vi.advanceTimersByTimeAsync(51)
      expect(onReady).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(
        'audio-feedは起動しましたが音声フレームを返しませんでした'
      )
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      child.emit('close', null, 'SIGTERM')
      expect(onExit.mock.calls[0][0].reason).toBe('first PCM frame timeout')
    } finally {
      vi.useRealTimers()
    }
  })

  it('start中の再start(デバイス変更)は前のプロセスを畳み、古いstdoutを無視する', () => {
    const first = fakeChild()
    const second = fakeChild()
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second)
    const frames: Buffer[] = []
    const feed = new MicFeed({
      helperPath: '/tmp/audio-feed',
      onFrame: (f) => frames.push(Buffer.from(f))
    })
    feed.start('Old Mic')
    feed.start('New Mic')
    expect(first.kill).toHaveBeenCalledWith('SIGTERM')
    first.stdout.write(Buffer.alloc(FRAME_BYTES)) // 旧プロセスの遅延データは破棄
    expect(frames).toHaveLength(0)
    second.stdout.write(Buffer.alloc(FRAME_BYTES))
    expect(frames).toHaveLength(1)
    feed.stop()
  })
})
