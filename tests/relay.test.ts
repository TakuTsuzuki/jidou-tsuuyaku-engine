import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  RelaySequenceTracker,
  appendRelayQuery,
  buildClientAudio,
  buildStartSessionRequest,
  decideRelayClose,
  decideRelaySessionEnded,
  mapRelaySttResult,
  mapRelayTranslationResult,
  reduceRelayAvailability
} from '../src/main/commercial/relay/protocol'
import { RelaySessionApi } from '../src/main/commercial/relay/http'
import { RelayClient, type RelaySocketLike } from '../src/main/commercial/relay/client'

describe('S39 relay contract pure logic', () => {
  it('CORE-5: zhを含む言語ペアとmodeをStartSessionRequestへ写像する', () => {
    expect(
      buildStartSessionRequest({
        meetingId: 'meeting-zh-1',
        mode: 'consecutive',
        meetingLang: 'zh',
        myLang: 'ja'
      })
    ).toEqual({
      meeting_id: 'meeting-zh-1',
      mode: 'consecutive',
      meeting_language: 'zh',
      my_language: 'ja',
      protocol_version: 1,
      capability: {
        audio_input: { encoding: 'pcm_s16le', sample_rate_hz: 16_000, channels: 1 },
        normalized_events: ['stt', 'translation', 'usage_evidence']
      }
    })
  })

  it('再接続URLは契約のquery 4項だけを付け、tokenを含めない', () => {
    const url = appendRelayQuery('wss://relay.example/ws/relay', {
      sessionId: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
      meetingId: 'meeting-a',
      sessionGeneration: 7,
      lastAckedSeq: 23
    })
    const parsed = new URL(url)
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
      meeting_id: 'meeting-a',
      session_generation: '7',
      last_acked_seq: '23'
    })
    expect(url).not.toMatch(/token|bearer|authorization/i)
  })

  it('client audio seqはremote/my共通で単調増加しPCM16をそのままbase64化する', () => {
    const first = buildClientAudio(0, 'remote', Buffer.from([0x01, 0x02]))
    const second = buildClientAudio(1, 'my', Buffer.from([0x03, 0x04]))
    expect(first).toEqual({ type: 'audio', seq: 0, lane: 'remote', data: 'AQI=' })
    expect(second).toEqual({ type: 'audio', seq: 1, lane: 'my', data: 'AwQ=' })
  })

  it('stt_resultとtranslation_resultをengine DTOへverbatim写像する', () => {
    expect(
      mapRelaySttResult({
        type: 'stt_result',
        seq: 4,
        session_generation: 2,
        utterance_id: 'utt-zh',
        lane: 'remote',
        text: '你好',
        is_final: true,
        language: 'zh',
        speaker: 'S2',
        start_ms: 120,
        end_ms: 380
      })
    ).toEqual({
      utteranceId: 'utt-zh',
      text: '你好',
      isFinal: true,
      lang: 'zh',
      speaker: 'S2',
      startMs: 120,
      endMs: 380
    })
    expect(
      mapRelayTranslationResult({
        type: 'translation_result',
        seq: 5,
        session_generation: 2,
        segment_id: 'utt-zh',
        lane: 'remote',
        language: 'ja',
        text: 'こんにちは',
        done: true
      })
    ).toEqual({ segmentId: 'utt-zh', lang: 'ja', text: 'こんにちは', done: true })
  })

  it('ACKは受信最大seqへ進み、同一replayを許可し、同seq改変を拒否する', () => {
    const tracker = new RelaySequenceTracker()
    const first = { type: 'quota_warning', seq: 8, session_generation: 1, remaining_seconds: 600, level: 10 }
    expect(tracker.accept(first)).toEqual({ accepted: true, ackSeq: 8, duplicate: false })
    expect(tracker.accept({ ...first })).toEqual({ accepted: true, ackSeq: 8, duplicate: true })
    expect(() => tracker.accept({ ...first, remaining_seconds: 599 })).toThrow('seq_integrity')
    expect(
      tracker.accept({ type: 'quota_warning', seq: 11, session_generation: 2, remaining_seconds: 300, level: 5 })
    ).toEqual({ accepted: true, ackSeq: 11, duplicate: false })
  })

  it('4403 reason別の再接続裁定を契約どおりにする', () => {
    expect(decideRelayClose(4403, 'stale_token')).toBe('refresh_token_then_reconnect')
    expect(decideRelayClose(4403, 'takeover_limited')).toBe('backoff_reconnect')
    for (const reason of ['not_found', 'forbidden', 'seq_integrity']) {
      expect(decideRelayClose(4403, reason)).toBe('stop')
    }
    expect(decideRelayClose(1012, 'reconnect')).toBe('backoff_reconnect')
    expect(decideRelayClose(1000, '', 'replaced')).toBe('backoff_reconnect')
    expect(decideRelayClose(1000, 'normal')).toBe('stop')
  })

  it('session_endedは接続交換とlogical session終端を分けて裁定する', () => {
    expect(decideRelaySessionEnded('replaced')).toBe('connection_replaced')
    expect(decideRelaySessionEnded('quota_exhausted')).toBe('quota_exhausted')
    for (const reason of ['heartbeat_lost', 'idle_timeout', 'max_duration', 'error'] as const) {
      expect(decideRelaySessionEnded(reason)).toBe('retry_session')
    }
    for (const reason of ['normal', 'frozen', 'superseded'] as const) {
      expect(decideRelaySessionEnded(reason)).toBe('stop')
    }
  })

  it('接続不能/quota/staleはクラウドだけを縮退し、readyで復帰する', () => {
    let state = reduceRelayAvailability(undefined, { type: 'configured' })
    expect(state).toEqual({ configured: true, available: true, reason: null })
    state = reduceRelayAvailability(state, { type: 'unavailable', reason: 'connection_failed' })
    expect(state).toEqual({ configured: true, available: false, reason: 'connection_failed' })
    state = reduceRelayAvailability(state, { type: 'ready' })
    expect(state).toEqual({ configured: true, available: true, reason: null })
    state = reduceRelayAvailability(state, { type: 'unavailable', reason: 'quota_exhausted' })
    expect(state.available).toBe(false)
    expect(state.reason).toBe('quota_exhausted')
  })
})

describe('S39 relay HTTP and WebSocket boundaries', () => {
  it('POST /api/sessionsはBearerとIdempotency-Keyを送り、応答喪失時はactive確認後に再作成する', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: '11111111-1111-4111-8111-111111111111',
            meeting_id: 'meeting-http',
            ws_url: 'wss://relay.example/ws/relay',
            protocol_version: 1,
            session_generation: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: '22222222-2222-4222-8222-222222222222',
            meeting_id: 'meeting-http',
            ws_url: 'wss://relay.example/ws/relay',
            protocol_version: 1,
            session_generation: 2,
            rate_card_version: 'v1',
            runway: {},
            warning_thresholds: {}
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
    const keys = ['idem-000000000001', 'idem-000000000002']
    const api = new RelaySessionApi({
      apiUrl: 'https://api.example',
      accessToken: vi.fn(async () => 'access-token'),
      fetch: fetcher,
      idempotencyKey: () => keys.shift()!
    })

    const session = await api.start({
      meetingId: 'meeting-http',
      mode: 'listen',
      meetingLang: 'auto',
      myLang: 'ja'
    })
    expect(session.session_id).toBe('22222222-2222-4222-8222-222222222222')
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.example/api/sessions',
      'https://api.example/api/sessions/active',
      'https://api.example/api/sessions/11111111-1111-4111-8111-111111111111',
      'https://api.example/api/sessions'
    ])
    const firstHeaders = new Headers(fetcher.mock.calls[0]![1]?.headers)
    const retryHeaders = new Headers(fetcher.mock.calls[3]![1]?.headers)
    expect(firstHeaders.get('Authorization')).toBe('Bearer access-token')
    expect(firstHeaders.get('Idempotency-Key')).toBe('idem-000000000001')
    expect(retryHeaders.get('Idempotency-Key')).toBe('idem-000000000002')
  })

  it('WSはBearer header、ACK、10秒heartbeat、stale_token更新後の4項再接続を行う', async () => {
    vi.useFakeTimers()
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      send(data: string): void { this.sent.push(data) }
      close(): void {}
    }
    const sockets: FakeSocket[] = []
    const opens: Array<{ url: string; headers: Record<string, string> }> = []
    const accessToken = vi.fn(async (refresh: boolean) => (refresh ? 'fresh-token' : 'old-token'))
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws',
        ws_url: 'wss://relay.example/ws/relay',
        protocol_version: 1,
        session_generation: 3
      },
      accessToken,
      socketFactory: (url, headers) => {
        opens.push({ url, headers })
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      reconnectBaseMs: 100,
      onEvent: vi.fn(),
      onUnavailable: vi.fn()
    })
    const starting = client.start()
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0]!.emit('open')
    sockets[0]!.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c', meeting_id: 'meeting-ws',
      session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    await starting
    expect(opens[0]!.headers).toEqual({ Authorization: 'Bearer old-token' })

    sockets[0]!.emit('message', JSON.stringify({
      type: 'quota_warning', seq: 7, session_generation: 4, remaining_seconds: 600, level: 10
    }))
    expect(JSON.parse(sockets[0]!.sent.at(-1)!)).toEqual({ type: 'ack', seq: 7 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sockets[0]!.sent.map((message) => JSON.parse(message))).toContainEqual({ type: 'heartbeat' })

    sockets[0]!.emit('close', 4403, Buffer.from('stale_token'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    expect(accessToken).toHaveBeenCalledWith(true)
    expect(opens[1]!.headers).toEqual({ Authorization: 'Bearer fresh-token' })
    expect(new URL(opens[1]!.url).searchParams.get('last_acked_seq')).toBe('7')
    expect(new URL(opens[1]!.url).searchParams.get('session_generation')).toBe('4')
    client.stop()
    vi.useRealTimers()
  })
})
