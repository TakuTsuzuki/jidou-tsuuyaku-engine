import { afterEach, describe, expect, it, vi } from 'vitest'
import { runVirtualMicSelfTest, selfTestTonePcm } from '../src/main/audioSelfTest'

/**
 * S6-7(S33-4b): AI音声経路の自己診断のmain移設。
 * 旧rendererのdiagnostics.ts(AudioContext+getUserMediaのループバック)を、
 * ネイティブ再生(audio-play)+ネイティブ取込(audio-feed)による同等検証へ置換した。
 */

function makeDeps(devices: Array<{ name: string; inputs: number; outputs: number }>, playerReadyOnStart = true): {
  deps: Parameters<typeof runVirtualMicSelfTest>[0]
  playerStarts: string[]
  feedStarts: string[]
  written: Buffer[]
  emitReady(): void
  emitPlayerReady(): void
  emitError(message: string): void
  emitPlayerError(message: string): void
  emitPlayerExit(): void
  emitExit(): void
  emitFrame(frame: ArrayBuffer): void
} {
  const playerStarts: string[] = []
  const feedStarts: string[] = []
  const written: Buffer[] = []
  let feedHandlers: {
    onFrame(frame: ArrayBuffer): void
    onReady?(): void
    onError(message: string): void
    onExit(info: { reason: string; uptimeMs: number }): void
  } | null = null
  let playerError: ((message: string) => void) | undefined
  let playerExit: ((info: { reason: string }) => void) | undefined
  let playerReady: (() => void) | undefined
  return {
    playerStarts,
    feedStarts,
    written,
    emitReady: () => feedHandlers?.onReady?.(),
    emitPlayerReady: () => playerReady?.(),
    emitError: (message) => feedHandlers?.onError(message),
    emitPlayerError: (message) => playerError?.(message),
    emitPlayerExit: () => playerExit?.({ reason: 'SIGKILL' }),
    emitExit: () => feedHandlers?.onExit({ reason: 'device-lost', uptimeMs: 10 }),
    emitFrame: (frame) => feedHandlers?.onFrame(frame),
    deps: {
      deviceStatus: async () => ({ devices, defaultInput: 'mic' }),
      virtualMicCandidates: ['NinjaMic 16ch', 'BlackHole 16ch'],
      createPlayer: (handlers) => {
        playerError = handlers.onError
        playerExit = handlers.onExit
        playerReady = handlers.onReady
        return {
        start: (device: string) => {
          playerStarts.push(device)
          if (playerReadyOnStart) playerReady?.()
        },
        write: (frame: ArrayBuffer | Buffer) => {
          written.push(Buffer.isBuffer(frame) ? frame : Buffer.from(frame))
          return { kind: 'admitted' as const, backpressured: false }
        },
        end: () => {},
        abort: () => {},
        isRunning: () => true
      } },
      createFeed: (handlers) => {
        feedHandlers = handlers as typeof feedHandlers
        return {
          start: (device: string) => feedStarts.push(device),
          stop: () => {}
        }
      },
      listenMs: 20,
      readyTimeoutMs: 20
    }
  }
}

const vmicDevices = [
  { name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 },
  { name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
]

describe('S6-7 runVirtualMicSelfTest(main所有のループバック自己診断)', () => {
  afterEach(() => vi.useRealTimers())

  it('再生helperの起動が観測窓を超えても実ready後からトーンを観測する', async () => {
    vi.useFakeTimers()
    const h = makeDeps(vmicDevices, false)
    h.deps.readyTimeoutMs = 2_000
    h.deps.listenMs = 900
    const settled = vi.fn()
    const result = runVirtualMicSelfTest(h.deps).then(settled)
    await vi.advanceTimersByTimeAsync(0)
    h.emitReady()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).not.toHaveBeenCalled()
    expect(h.written).toHaveLength(0)
    h.emitPlayerReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.written).toHaveLength(1)
    h.emitFrame(new Int16Array(160).fill(5_000).buffer)
    await vi.advanceTimersByTimeAsync(900)
    await result
    expect(settled).toHaveBeenCalledExactlyOnceWith('ok')
  })

  it('再生helperが永続未準備なら有界にunavailableとし、遅着readyで送信しない', async () => {
    vi.useFakeTimers()
    const h = makeDeps(vmicDevices, false)
    const result = runVirtualMicSelfTest(h.deps)
    await vi.advanceTimersByTimeAsync(0)
    h.emitReady()
    await vi.advanceTimersByTimeAsync(20)
    await expect(result).resolves.toBe('unavailable')
    h.emitPlayerReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.written).toHaveLength(0)
  })

  it.each(['emitError', 'emitPlayerError', 'emitExit', 'emitPlayerExit'] as const)('%s: 再生準備中の失敗は遅着readyで成功に戻らない', async failure => {
    vi.useFakeTimers()
    const h = makeDeps(vmicDevices, false)
    const result = runVirtualMicSelfTest(h.deps)
    await vi.advanceTimersByTimeAsync(0)
    h.emitReady()
    await vi.advanceTimersByTimeAsync(0)
    h[failure]('audio device failed')
    h.emitPlayerReady()
    await vi.advanceTimersByTimeAsync(20)
    await expect(result).resolves.toBe('unavailable')
    expect(h.written).toHaveLength(0)
  })

  it('診断トーンを送る前に届いた音声を診断成功へ流用しない', async () => {
    const h = makeDeps(vmicDevices)
    const result = runVirtualMicSelfTest(h.deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    h.emitFrame(new Int16Array(160).fill(5_000).buffer)
    h.emitReady()
    await expect(result).resolves.toBe('no-signal')
  })

  it.each(['emitError', 'emitPlayerError', 'emitExit', 'emitPlayerExit'] as const)('%s: 受信後でも診断途中の失敗を成功にしない', async (failure) => {
    const h = makeDeps(vmicDevices)
    const result = runVirtualMicSelfTest(h.deps)
    await new Promise(resolve => setTimeout(resolve, 0))
    h.emitReady()
    await new Promise(resolve => setTimeout(resolve, 0))
    h.emitFrame(new Int16Array(160).fill(5_000).buffer)
    h[failure]('audio device failed')
    await expect(result).resolves.toBe('unavailable')
  })

  it('テストトーンを仮想マイク出力へ再生し、同じ仮想マイク入力で受信できたらok', async () => {
    const h = makeDeps(vmicDevices)
    const resultPromise = runVirtualMicSelfTest(h.deps)
    await new Promise((resolve) => setTimeout(resolve, 0)) // deviceStatus解決→feed起動を待つ
    expect(h.playerStarts).toHaveLength(0)
    h.emitReady()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // ループバック: 受信側へ有意な信号が届いた
    h.emitFrame(new Int16Array(160).fill(5_000).buffer as ArrayBuffer)
    await expect(resultPromise).resolves.toBe('ok')

    expect(h.playerStarts).toEqual(['NinjaMic 16ch'])
    expect(h.feedStarts).toEqual(['NinjaMic 16ch'])
    // 送信信号は非無音のトーン
    expect(h.written.length).toBeGreaterThan(0)
    const tone = new Int16Array(h.written[0].buffer, h.written[0].byteOffset, h.written[0].length / 2)
    expect(Math.max(...tone.map(Math.abs))).toBeGreaterThan(1_000)
  })

  it('受信側が無音のままならno-signal(ドライバのループバック異常)', async () => {
    const h = makeDeps(vmicDevices)
    const resultPromise = runVirtualMicSelfTest(h.deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    h.emitReady()
    h.emitFrame(new Int16Array(160).buffer as ArrayBuffer) // デジタル無音
    await expect(resultPromise).resolves.toBe('no-signal')
  })

  it('NinjaMic 16chの実測channel-mix減衰後でも既知トーンを検出する', async () => {
    const h = makeDeps(vmicDevices)
    h.deps.peakThreshold = 64
    const resultPromise = runVirtualMicSelfTest(h.deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    h.emitReady()
    await new Promise(resolve => setTimeout(resolve, 0))
    h.emitFrame(new Int16Array(160).fill(96).buffer as ArrayBuffer)
    await expect(resultPromise).resolves.toBe('ok')
  })

  it('受信helperがreadyになる前に失敗した場合は経路故障と断定せずunavailable', async () => {
    const h = makeDeps(vmicDevices)
    const resultPromise = runVirtualMicSelfTest(h.deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    h.emitError('AudioUnitInitialize failed')
    await expect(resultPromise).resolves.toBe('unavailable')
    expect(h.playerStarts).toHaveLength(0)
  })

  it('仮想マイク不在はno-device(ヘルパーを一切起動しない=フェイルクローズ)', async () => {
    const h = makeDeps([
      { name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 },
      { name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
    ])
    await expect(runVirtualMicSelfTest(h.deps)).resolves.toBe('no-device')
    expect(h.playerStarts).toHaveLength(0)
    expect(h.feedStarts).toHaveLength(0)
  })

  it('入出力の揃わない疑似デバイス(入力のみ)はループバック対象にしない', async () => {
    const h = makeDeps([{ name: 'NinjaMic 16ch', inputs: 16, outputs: 0 }])
    await expect(runVirtualMicSelfTest(h.deps)).resolves.toBe('no-device')
  })

  it('デバイス一覧の取得失敗はno-device(例外を漏らさない)', async () => {
    const h = makeDeps(vmicDevices)
    h.deps.deviceStatus = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(runVirtualMicSelfTest(h.deps)).resolves.toBe('no-device')
  })
})

describe('selfTestTonePcm', () => {
  it('440Hz/指定長のPCM16トーンを生成する', () => {
    const pcm = new Int16Array(selfTestTonePcm(24_000, 100))
    expect(pcm.length).toBe(2_400)
    expect(Math.max(...pcm.map(Math.abs))).toBeGreaterThan(8_000)
  })
})
