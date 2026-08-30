import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachWsHeartbeat } from '../src/main/pipeline/wsHeartbeat'
import type WebSocket from 'ws'

class FakeWs extends EventEmitter {
  readonly OPEN = 1
  readyState = 1
  pings = 0
  autoPong = true
  ping(): void {
    this.pings += 1
    if (this.autoPong) queueMicrotask(() => this.emit('pong'))
  }
}

const asWs = (fake: FakeWs): WebSocket => fake as unknown as WebSocket

describe('S52-1 wsHeartbeat: 閉じずに沈黙するWSの検知', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('pongが返っている限りonDeadを呼ばない', async () => {
    const ws = new FakeWs()
    const onDead = vi.fn()
    attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(ws.pings).toBe(5)
    expect(onDead).not.toHaveBeenCalled()
  })

  it('pong無応答が1インターバル続いたらonDeadを1回だけ呼ぶ', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const onDead = vi.fn()
    attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    await vi.advanceTimersByTimeAsync(1000) // ping送信
    expect(onDead).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000) // pong未着で死亡判定
    expect(onDead).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000) // 以後は何も起きない
    expect(onDead).toHaveBeenCalledTimes(1)
    expect(ws.pings).toBe(1)
  })

  it('OPEN以外の間はpingせず、閉じた接続を死亡と誤判定しない', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    ws.readyState = 0 // CONNECTING
    const onDead = vi.fn()
    attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    await vi.advanceTimersByTimeAsync(3000)
    expect(ws.pings).toBe(0)
    expect(onDead).not.toHaveBeenCalled()
  })

  it('closeイベントで自動detachし、以後onDeadを呼ばない', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const onDead = vi.fn()
    attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    await vi.advanceTimersByTimeAsync(1000)
    ws.emit('close')
    await vi.advanceTimersByTimeAsync(5000)
    expect(onDead).not.toHaveBeenCalled()
  })

  it('detach後はpingもonDeadも止まる', async () => {
    const ws = new FakeWs()
    ws.autoPong = false
    const onDead = vi.fn()
    const detach = attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    detach()
    await vi.advanceTimersByTimeAsync(5000)
    expect(ws.pings).toBe(0)
    expect(onDead).not.toHaveBeenCalled()
  })

  it('ping送信の同期例外は握りつぶし、既存のerror/close経路に任せる', async () => {
    const ws = new FakeWs()
    ws.ping = () => {
      throw new Error('EPIPE')
    }
    const onDead = vi.fn()
    attachWsHeartbeat(asWs(ws), { intervalMs: 1000, onDead })
    await vi.advanceTimersByTimeAsync(3000)
    expect(onDead).not.toHaveBeenCalled()
  })
})
