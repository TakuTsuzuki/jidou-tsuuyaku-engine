import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PCM16_16K_MONO_FORMAT, PCM_FRAME_BYTES } from '@shared/pcm'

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

  it('1分間の7回目のexit 3後も30秒backoffで再起動し、60秒安定後は通常cadenceへ戻る', async () => {
    const children: FakeChild[] = []
    spawnMock.mockImplementation(() => {
      const child = fakeChild()
      children.push(child)
      return child
    })
    const notifications = vi.fn()
    const { startSystemTap, TAP_EXIT_DEVICE_CHANGED } =
      await import('../src/main/pipeline/capture/systemTap')
    const tap = startSystemTap('/fixture/audio-tap', vi.fn(), notifications)

    announceReady(children[0])
    await expect(tap.ready).resolves.toBe(true)

    for (let exit = 1; exit <= 6; exit++) {
      children.at(-1)!.emit('close', TAP_EXIT_DEVICE_CHANGED, null)
      await vi.advanceTimersByTimeAsync(1_000)
      announceReady(children.at(-1)!)
    }

    children.at(-1)!.emit('close', TAP_EXIT_DEVICE_CHANGED, null)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(children).toHaveLength(7)
    await vi.advanceTimersByTimeAsync(1)
    expect(children).toHaveLength(8)
    announceReady(children.at(-1)!)

    children.at(-1)!.emit('close', TAP_EXIT_DEVICE_CHANGED, null)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(children).toHaveLength(9)
    announceReady(children.at(-1)!)

    expect(notifications.mock.calls.filter(([m]) => String(m).includes('keeps exiting'))).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(notifications.mock.calls.filter(([m]) => String(m).includes('recovered'))).toHaveLength(1)

    children.at(-1)!.emit('close', TAP_EXIT_DEVICE_CHANGED, null)
    await vi.advanceTimersByTimeAsync(999)
    expect(children).toHaveLength(9)
    await vi.advanceTimersByTimeAsync(1)
    expect(children).toHaveLength(10)

    tap.stop()
  })
})
