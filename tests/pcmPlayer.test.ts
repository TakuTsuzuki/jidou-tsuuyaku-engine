import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', () => ({ spawn: spawnMock }))

import { PcmPlayer } from '../src/main/audio/pcmPlayer'
import {
  SPEAK_DECLICK_RAMP_MS,
  SPEAK_DUCK_HANGOVER_MS,
  SPEAK_REALTIME_PREROLL_MS,
  SPEAK_REALTIME_REPREROLL_MS,
  SPEAK_REBUFFER_AFTER_MS
} from '@shared/micRouting'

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
 * S33-4b PcmPlayer: audio-play --stream(mainネイティブ再生)のプロセス境界。
 * リング/プリロールの意味論はヘルパー(Swift)側にあり、ここはspawn引数・
 * stdinストリーム・stderrイベント(position/drained)の配線だけを検証する。
 */
describe('S33-4b PcmPlayer(audio-play --streamセッション)', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  it('CORE-4 T116: 入力rateと厳密UID指定をaudio-playへ渡す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({
      helperPath: '/tmp/audio-play',
      inputRate: 24_000,
      deviceUidForName: (name) => name === 'NinjaMic 16ch' ? 'uid-ninja' : null
    })

    player.start('NinjaMic 16ch')

    expect(spawnMock.mock.calls[0][1]).toEqual([
      '--stream',
      'NinjaMic 16ch',
      '24000',
      String(SPEAK_REALTIME_PREROLL_MS),
      String(SPEAK_REALTIME_REPREROLL_MS),
      String(SPEAK_REBUFFER_AFTER_MS),
      String(SPEAK_DECLICK_RAMP_MS),
      String(SPEAK_DUCK_HANGOVER_MS),
      '--device-uid',
      'uid-ninja'
    ])
    player.abort()
  })

  it('--stream引数(デバイス/入力レート/プリロール系ms)でspawnし、writeをstdinへ流す', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000 })

    player.start('NinjaMic 16ch')
    expect(spawnMock).toHaveBeenCalledWith(
      '/tmp/audio-play',
      [
        '--stream',
        'NinjaMic 16ch',
        '24000',
        String(SPEAK_REALTIME_PREROLL_MS),
        String(SPEAK_REALTIME_REPREROLL_MS),
        String(SPEAK_REBUFFER_AFTER_MS),
        String(SPEAK_DECLICK_RAMP_MS),
        String(SPEAK_DUCK_HANGOVER_MS)
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )

    const frame = new Int16Array([1, -1, 2, -2])
    expect(player.write(frame.buffer as ArrayBuffer)).toBe(true)
    expect(child.stdin.read()).toEqual(Buffer.from(frame.buffer))
    expect(player.isRunning()).toBe(true)
  })

  it('stderrのposition/drainedイベントをコールバックへ配る(分断行も再結合)', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const positions: Array<{ playedFrames: number; playing: boolean; underruns: number; rebuffers: number }> = []
    const drained = vi.fn()
    const player = new PcmPlayer({
      helperPath: '/tmp/audio-play',
      inputRate: 24_000,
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

  it('end()はstdinを閉じるだけ(graceful drain)、abort()はSIGTERMで即停止する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000 })
    player.start('NinjaMic 16ch')

    player.end()
    expect(child.kill).not.toHaveBeenCalled()
    expect(child.stdin.writableEnded).toBe(true)

    // drain待ちの間もrunning扱い(遅延chunkはend後に受けない=呼び出し側のガード)
    expect(player.write(new ArrayBuffer(2))).toBe(false)

    player.abort()
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(player.isRunning()).toBe(false)
  })

  it('drained後のcloseはonExitを出さず、予期しないcloseだけをonExitへ通知する', () => {
    const child = fakeChild()
    spawnMock.mockReturnValue(child)
    const onExit = vi.fn()
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onExit })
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
    const player = new PcmPlayer({ helperPath: '/tmp/audio-play', inputRate: 24_000, onError })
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
      prerollMs: 0
    })
    player.start('NinjaMic 16ch')
    const args = spawnMock.mock.calls[0][1] as string[]
    expect(args[2]).toBe('22050')
    expect(args[3]).toBe('0')
  })
})
