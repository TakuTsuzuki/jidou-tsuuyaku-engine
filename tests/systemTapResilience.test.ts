import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PCM16_16K_MONO_FORMAT, PCM_FRAME_BYTES } from '@shared/pcm'
import type { AudioFrameTiming } from '../src/main/audio/frameTimeline'

const spawnMock = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', () => ({ spawn: spawnMock }))

interface FakeChild extends EventEmitter {
  stdout: EventEmitter
  stderr: EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
  stdin: { end: ReturnType<typeof vi.fn> }
  kill: ReturnType<typeof vi.fn>
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new EventEmitter()
  child.stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  child.stdin = { end: vi.fn() }
  child.kill = vi.fn()
  return child
}

function announceReady(child: FakeChild): void {
  child.stderr.emit(
    'data',
    `${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\n`
  )
  child.stdout.emit('data', Buffer.alloc(PCM_FRAME_BYTES))
}

describe('S6-9改2/T131: system tap再起動嵐からの自己回復', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    spawnMock.mockReset()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('1分間の7回目のunexpected exit後も30秒backoffで再起動し、60秒PCM安定後は通常cadenceへ戻る', async () => {
    const children: FakeChild[] = []
    spawnMock.mockImplementation(() => {
      const child = fakeChild()
      children.push(child)
      return child
    })
    const notifications = vi.fn()
    const { startSystemTap } = await import('../src/main/pipeline/capture/systemTap')
    const tap = startSystemTap('/fixture/audio-tap', vi.fn(), notifications)

    announceReady(children[0])
    await expect(tap.ready).resolves.toBe(true)

    for (let exit = 1; exit <= 6; exit++) {
      children.at(-1)!.emit('close', 1, null)
      await vi.advanceTimersByTimeAsync(1_000)
      announceReady(children.at(-1)!)
    }

    children.at(-1)!.emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(children).toHaveLength(7)
    await vi.advanceTimersByTimeAsync(1)
    expect(children).toHaveLength(8)
    announceReady(children.at(-1)!)

    children.at(-1)!.emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(children).toHaveLength(9)
    announceReady(children.at(-1)!)

    expect(notifications.mock.calls.filter(([m]) => String(m).includes('keeps exiting'))).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(notifications.mock.calls.filter(([m]) => String(m).includes('recovered'))).toHaveLength(1)

    children.at(-1)!.emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(999)
    expect(children).toHaveLength(9)
    await vi.advanceTimersByTimeAsync(1)
    expect(children).toHaveLength(10)

    tap.stop()
  })

  it('再起動childもstatusだけでは回復扱いにせず、PCM 0なら期限内に終了して再試行する', async () => {
    const children: FakeChild[] = []
    spawnMock.mockImplementation(() => {
      const child = fakeChild()
      children.push(child)
      return child
    })
    const notifications = vi.fn()
    const { startSystemTap } = await import('../src/main/pipeline/capture/systemTap')
    const { config } = await import('../src/main/config')
    const tap = startSystemTap('/fixture/audio-tap', vi.fn(), notifications)
    announceReady(children[0])
    await expect(tap.ready).resolves.toBe(true)

    children[0].emit('close', 1, null)
    await vi.advanceTimersByTimeAsync(config.systemTap.restartDelayMs)
    const restarted = children[1]
    restarted.stderr.emit(
      'data',
      `${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\n`
    )
    await vi.advanceTimersByTimeAsync(config.systemTap.firstFrameTimeoutMs - 1)
    expect(restarted.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(restarted.kill).toHaveBeenCalledWith('SIGTERM')
    expect(notifications).toHaveBeenCalledWith(
      'System audio tap started but produced no PCM frame'
    )
    expect(notifications.mock.calls.some(([m]) => String(m).includes('recovered'))).toBe(false)

    restarted.emit('close', null, 'SIGTERM')
    await vi.advanceTimersByTimeAsync(config.systemTap.restartDelayMs)
    expect(children).toHaveLength(3)
    announceReady(children[2])
    tap.stop()
  })

  it('handle自体を作り直してもstream generationはprocess内で単調増加する', async () => {
    const children: FakeChild[] = []
    spawnMock.mockImplementation(() => {
      const child = fakeChild()
      children.push(child)
      return child
    })
    const { startSystemTap } = await import('../src/main/pipeline/capture/systemTap')
    const { CaptureTapLifecycle } = await import('../src/main/runtimeAudioGate')
    const framesByHandle: AudioFrameTiming[][] = []
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap: () => {
        const frames: AudioFrameTiming[] = []
        framesByHandle.push(frames)
        return startSystemTap(
          '/fixture/audio-tap',
          (_pcm, timing) => frames.push(timing),
          vi.fn()
        )
      },
      timeoutMs: 10_000
    })

    const first = lifecycle.start()
    await Promise.resolve()
    announceReady(children[0])
    await expect(first).resolves.toMatchObject({ ok: true, changed: true })

    const replacement = lifecycle.restart()
    await Promise.resolve()
    announceReady(children[1])
    await expect(replacement).resolves.toMatchObject({ ok: true, changed: true })

    expect(framesByHandle[0]).toHaveLength(1)
    expect(framesByHandle[1]).toHaveLength(1)
    expect(framesByHandle[1][0]).toMatchObject({ sequence: 0, discontinuity: true })
    expect(framesByHandle[1][0].streamGeneration)
      .toBeGreaterThan(framesByHandle[0][0].streamGeneration)
    lifecycle.stop()
  })
})
