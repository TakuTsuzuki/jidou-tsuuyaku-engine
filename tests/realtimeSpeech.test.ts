// S8: リアルタイム通訳レーン(docs/SPECS.md)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chooseSpeakLane,
  parseRealtimeEvent,
  RealtimeTranslateSession,
  resample16to24
} from '../src/main/pipeline/translate/realtimeSpeech'
import { config } from '../src/main/config'

const wsMock = vi.hoisted(() => {
  // S52-3: heartbeatが'pong'/'close'へ追加ハンドラを張るため、イベントごとに複数ハンドラを保持する
  class MockWebSocket {
    static readonly OPEN = 1
    readonly OPEN = 1
    readonly sent: string[] = []
    readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>()
    readyState = MockWebSocket.OPEN
    pings = 0
    terminated = false

    constructor(
      readonly url: string,
      readonly options: { headers?: Record<string, string> }
    ) {
      instances.push(this)
    }

    on(event: string, handler: (...args: unknown[]) => void): this {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set())
      this.handlers.get(event)!.add(handler)
      return this
    }

    off(event: string, handler: (...args: unknown[]) => void): this {
      this.handlers.get(event)?.delete(handler)
      return this
    }

    send(message: string): void {
      this.sent.push(message)
    }

    ping(): void {
      this.pings += 1
    }

    close(): void {
      this.readyState = 3
      // 実wsと同様、close手続きの完了でcloseイベントが出る(heartbeat detachの生命線)
      this.emit('close', 1000, Buffer.alloc(0))
    }

    terminate(): void {
      this.terminated = true
      this.readyState = 3
      this.emit('close', 1006, Buffer.alloc(0))
    }

    emit(event: string, ...args: unknown[]): void {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(...args)
    }
  }

  const instances: MockWebSocket[] = []
  return { MockWebSocket, instances }
})

vi.mock('ws', () => ({ default: wsMock.MockWebSocket }))

describe('S8-1 chooseSpeakLane: レーン選択', () => {
  it('OpenAIキーがあればrealtime、なければローカル段階パイプライン', () => {
    expect(chooseSpeakLane(true)).toBe('realtime')
    expect(chooseSpeakLane(false)).toBe('local')
  })
})

describe('S8-2 resample16to24: 16kHz→24kHz線形補間', () => {
  it('長さが3/2倍になる(800サンプル/50ms → 1200サンプル)', () => {
    expect(resample16to24(new Int16Array(800)).length).toBe(1200)
  })

  it('定常信号は値を保つ', () => {
    const out = resample16to24(new Int16Array([1000, 1000, 1000, 1000]))
    expect([...out].every((v) => v === 1000)).toBe(true)
  })

  it('線形ランプは中間値を補間する', () => {
    const out = resample16to24(new Int16Array([0, 300, 600, 900]))
    // pos = i*2/3: [0, 200, 400, 600, 800] → 補間値は単調増加
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1])
    expect(out[0]).toBe(0)
    expect(out[3]).toBe(600)
  })
})

describe('S8-3 parseRealtimeEvent: サーバイベントのパース', () => {
  it('output_audio.delta → PCMバッファ', () => {
    const pcm = Buffer.from(new Int16Array([1, -1, 32767]).buffer)
    const ev = parseRealtimeEvent(
      JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') })
    )
    expect(ev).toEqual({ kind: 'audio', pcm })
  })

  it('input/output transcript delta', () => {
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'session.input_transcript.delta', delta: 'こん' }))
    ).toEqual({ kind: 'inputTranscript', delta: 'こん' })
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'session.output_transcript.delta', delta: 'He' }))
    ).toEqual({ kind: 'outputTranscript', delta: 'He' })
  })

  it('errorイベントはメッセージを取り出す', () => {
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'error', error: { message: 'bad' } }))
    ).toEqual({ kind: 'error', message: 'bad' })
  })

  it('未知タイプ・壊れたJSONはnull(セッションを止めない)', () => {
    expect(parseRealtimeEvent(JSON.stringify({ type: 'session.created' }))).toBeNull()
    expect(parseRealtimeEvent('{oops')).toBeNull()
  })
})

describe('S7-19(v2) RealtimeTranslateSession: EpiAgent準拠の送信', () => {
  it('transportのclean closeもerrorと同じく通知し、明示closeは通知しない', () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent })
    const socket = wsMock.instances.at(-1)!

    socket.emit('open')
    socket.emit('close', 1000, Buffer.from('provider shutdown'))
    expect(onEvent).toHaveBeenCalledWith({
      kind: 'error',
      message: 'realtime websocket closed unexpectedly (1000: provider shutdown)'
    })

    const explicit = new RealtimeTranslateSession('test-key', 'en', { onEvent })
    const explicitSocket = wsMock.instances.at(-1)!
    explicit.close()
    explicitSocket.emit('close', 1000, Buffer.alloc(0))
    expect(onEvent).toHaveBeenCalledTimes(1)
    session.close()
  })

  it('1200サンプル×2を480サンプル×5へ分割し、端数を次回入力へ繰り越す', () => {
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!

    const first = Int16Array.from({ length: 1200 }, (_, i) => i)
    const second = Int16Array.from({ length: 1200 }, (_, i) => i + 1200)
    session.sendAudio24(first.buffer)
    expect(socket.sent).toHaveLength(0)
    socket.emit('open')

    const audioMessagesAfterFirst = socket.sent
      .map((message) => JSON.parse(message) as { type: string; audio?: string })
      .filter((message) => message.type === 'session.input_audio_buffer.append')
    expect(audioMessagesAfterFirst).toHaveLength(2)

    session.sendAudio24(second.buffer)
    const audioMessages = socket.sent
      .map((message) => JSON.parse(message) as { type: string; audio?: string })
      .filter((message) => message.type === 'session.input_audio_buffer.append')
    expect(audioMessages).toHaveLength(5)

    const chunks = audioMessages.map(({ audio }) => {
      const bytes = Buffer.from(audio!, 'base64')
      const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      return new Int16Array(exact)
    })
    expect(chunks.every((chunk) => chunk.length === 480)).toBe(true)
    expect(chunks[2][0]).toBe(960)
    expect(chunks[2][239]).toBe(1199)
    expect(chunks[2][240]).toBe(1200)
    expect(chunks[4][479]).toBe(2399)
    session.close()
  })

  it('Safety Identifierヘッダを付ける', () => {
    const session = new RealtimeTranslateSession('test-key', 'zh', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!

    expect(socket.options.headers).toMatchObject({
      Authorization: 'Bearer test-key',
      'OpenAI-Safety-Identifier': 'jido-tsuyaku-local'
    })
    session.close()
  })
})

/**
 * S52-3: 「閉じずに沈黙する」WS(half-open TCP・サーバwedge)はerror/closeイベントを出さず、
 * 同時通訳ONのまま相手に無音が届き続ける。プロトコルping/pongで検知し、既存のtransport
 * 終端通知(→live.tsのreconnectAfterError/recordFailure)へ合流させる
 */
describe('S52-3 RealtimeTranslateSession: WS沈黙検知(heartbeat)', () => {
  const intervalMs = config.speak.realtime.heartbeatIntervalMs

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('pongが返っている限りエラーを出さない', async () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(intervalMs)
      socket.emit('pong')
    }
    expect(socket.pings).toBe(3)
    expect(onEvent).not.toHaveBeenCalled()
    session.close()
  })

  it('pong無応答でterminateし、既存のerror通知経路へ1回だけ合流する', async () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    await vi.advanceTimersByTimeAsync(intervalMs) // ping送信
    expect(onEvent).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(intervalMs) // pong未着→死亡判定
    expect(socket.terminated).toBe(true)
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onEvent).toHaveBeenCalledWith({
      kind: 'error',
      message: 'realtime websocket silent (heartbeat timeout)'
    })
    // terminate起因のcloseイベントで二重通知しない
    await vi.advanceTimersByTimeAsync(intervalMs * 3)
    expect(onEvent).toHaveBeenCalledTimes(1)
    session.close()
  })

  it('明示close後はpingもエラーも出ない(誤検知しない)', async () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')
    session.close()

    await vi.advanceTimersByTimeAsync(intervalMs * 4)
    expect(socket.pings).toBe(0)
    expect(onEvent).not.toHaveBeenCalled()
  })
})

/** S52-3: open前の音声キューは有界(接続確立が長引いても50msg/sで無限蓄積しない) */
describe('S52-3 RealtimeTranslateSession: open前音声キューの上限', () => {
  it('上限超過は古い方から捨て、open時に新しい方だけを送る', () => {
    const max = config.speak.realtime.preOpenQueueMaxFrames
    const overflow = 10
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!

    for (let i = 0; i < max + overflow; i++) {
      session.sendAudio24(new Int16Array(480).fill(i).buffer)
    }
    socket.emit('open')

    const audio = socket.sent
      .map((message) => JSON.parse(message) as { type: string; audio?: string })
      .filter((message) => message.type === 'session.input_audio_buffer.append')
    expect(audio).toHaveLength(max)
    // 先頭overflow個(0..9)が捨てられ、最新側が残る
    expect(Buffer.from(audio[0].audio!, 'base64').readInt16LE(0)).toBe(overflow)
    expect(Buffer.from(audio.at(-1)!.audio!, 'base64').readInt16LE(0)).toBe(max + overflow - 1)
    session.close()
  })
})
