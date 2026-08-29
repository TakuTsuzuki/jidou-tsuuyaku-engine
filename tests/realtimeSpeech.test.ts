// S8: リアルタイム通訳レーン(docs/SPECS.md)
import { describe, expect, it, vi } from 'vitest'
import {
  chooseSpeakLane,
  parseRealtimeEvent,
  RealtimeTranslateSession,
  resample16to24
} from '../src/main/pipeline/translate/realtimeSpeech'

const wsMock = vi.hoisted(() => {
  class MockWebSocket {
    static readonly OPEN = 1
    readonly sent: string[] = []
    readonly handlers = new Map<string, (...args: unknown[]) => void>()
    readyState = MockWebSocket.OPEN

    constructor(
      readonly url: string,
      readonly options: { headers?: Record<string, string> }
    ) {
      instances.push(this)
    }

    on(event: string, handler: (...args: unknown[]) => void): this {
      this.handlers.set(event, handler)
      return this
    }

    send(message: string): void {
      this.sent.push(message)
    }

    close(): void {
      this.readyState = 3
    }

    emit(event: string, ...args: unknown[]): void {
      this.handlers.get(event)?.(...args)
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
