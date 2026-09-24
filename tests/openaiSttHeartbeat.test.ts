import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { OpenAiRealtimeSttSession } from '../experimental/cloud-stt/openaiSpeech'
import type { SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

/**
 * S52-2: クラウドSTTセッションWSの沈黙検知。
 * half-open TCP(スリープ復帰・AP切替)やサーバwedgeでWSがOPENのまま沈黙すると、
 * error/closeイベントが出ないため字幕が無言で止まり続け、音声はジャーナルから
 * 消費済みで失われる。wsHeartbeat(S52-1共通部品)をopen時に張り、onDeadで既存の
 * onError経路(→listen側のonRemoteSessionErrorリトライ機構)へ合流+terminateする。
 */

class FakeWs extends EventEmitter {
  readonly OPEN = 1
  readyState = 1
  sent: string[] = []
  pings = 0
  autoPong = true
  terminate = vi.fn()
  close = vi.fn()
  send(message: string): void {
    this.sent.push(message)
  }
  ping(): void {
    this.pings += 1
    if (this.autoPong) queueMicrotask(() => this.emit('pong'))
  }
}

const asWs = (fake: FakeWs): WebSocket => fake as unknown as WebSocket

function newSession(
  ws: FakeWs,
  heartbeatIntervalMs: number
): { session: OpenAiRealtimeSttSession; onError: ReturnType<typeof vi.fn> } {
  const onError = vi.fn()
  const opts: SttSessionOptions = {
    language: 'zh', // CORE-5: 非既定ペアでも同一挙動
    sampleRate: 16_000,
    channel: 'remote',
    onEvent: vi.fn(),
    onError
  }
  const session = new OpenAiRealtimeSttSession(
    asWs(ws),
    opts,
    { type: 'session.update' },
    vi.fn(),
    vi.fn(),
    60_000,
    heartbeatIntervalMs
  )
  return { session, onError }
}

describe('S52-2 openai-stt: 閉じずに沈黙するセッションWSの検知', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('pongが返っている限りonErrorを呼ばずterminateもしない', async () => {
    const ws = new FakeWs()
    const { onError } = newSession(ws, 1_000)
    ws.emit('open')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ws.pings).toBeGreaterThanOrEqual(4)
    expect(onError).not.toHaveBeenCalled()
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('pong無応答が続いたら既存のonError経路へ合流し、WSをterminateする(1回だけ)', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const { onError } = newSession(ws, 1_000)
    ws.emit('open')
    await vi.advanceTimersByTimeAsync(1_000) // ping送信
    expect(onError).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000) // pong未着=死亡判定
    expect(onError).toHaveBeenCalledTimes(1)
    expect((onError.mock.calls[0][0] as Error).message).toContain('heartbeat')
    expect(ws.terminate).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000) // 以後は再発火しない
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('close()済みセッションの死亡検知はonErrorを呼ばない(停止後の誤リトライ起動を防ぐ)', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const { session, onError } = newSession(ws, 1_000)
    ws.emit('open')
    await session.close()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(onError).not.toHaveBeenCalled()
  })

  it('closeイベントでheartbeatは自動detachされ、以後onErrorを重ねない', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const { onError } = newSession(ws, 1_000)
    ws.emit('open')
    await vi.advanceTimersByTimeAsync(1_000)
    ws.emit('close')
    onError.mockClear() // closeイベント自体の既存エラー通知はここでは対象外
    await vi.advanceTimersByTimeAsync(5_000)
    expect(onError).not.toHaveBeenCalled()
    expect(ws.pings).toBe(1)
  })

  it('heartbeat間隔0(未指定)はpingしない(既存挙動の維持)', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const { onError } = newSession(ws, 0)
    ws.emit('open')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ws.pings).toBe(0)
    expect(onError).not.toHaveBeenCalled()
  })
})
