import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RelaySequenceTracker,
  RelayEpochPcmQueue,
  appendRelayQuery,
  buildClientAudio,
  buildStartSessionRequest,
  decodeRelayServerEvent,
  decideRelayClose,
  decideRelaySessionRetry,
  decideRelaySessionEnded,
  mapRelaySttResult,
  mapRelayTranslationResult,
  relayDegradedReasonToUnavailable,
  reduceRelayAvailability,
  validateRelayWsUrl
} from '../src/main/commercial/relay/protocol'
import { createApplicationSelection, type RelayCloudAttemptEpoch } from '@shared/languageProfile'
import { PRODUCT_TO_WIRE_V1 } from '@shared/generated/languageCapabilities'
import { catalogFixture } from './fixtures/languageCatalog'
import { RelaySessionApi } from '../src/main/commercial/relay/http'
import {
  RelayClient,
  type RelayClientOptions,
  type RelaySocketLike
} from '../src/main/commercial/relay/client'
import {
  CommercialRelayCoordinator,
  createEffectZeroCommercialRelay
} from '../src/main/commercial/relay/coordinator'
import type { CommercialController } from '../src/main/commercial/auth'
import { boostDegradedReasonForRelay } from '../src/main/cloudRelayContract'
import type {
  RelaySessionReference,
  RelayStartedSessionReference,
  StartSessionInput
} from '../src/main/commercial/relay/protocol'

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

const runway = {
  rateCardVersion: 'rate-v1',
  inputWindowSeconds: 60,
  refillIntervalSeconds: 5,
  responseHolds: 2,
  maxTransferRealtimeMultiplier: 4 as const,
  warningThresholds: {
    preSessionMinutes: 90 as const,
    inSessionMinutes: [20, 10, 5] as const,
    purchasePrompt: { remainingMinutes: [10] as const, onExhaustion: true as const }
  }
}

const relaySession = (generation: number): RelayStartedSessionReference => ({
  session_id: `00000000-0000-4000-8000-${String(generation).padStart(12, '0')}`,
  meeting_id: 'meeting-topup',
  ws_url: 'wss://relay.example/ws/relay',
  protocol_version: 1,
  session_generation: generation,
  runway
})

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

class FakeCoordinatorClient {
  stopped = false
  readonly audio: Array<{ lane: string; pcm: Buffer }> = []
  private resolveStart: (() => void) | null = null

  constructor(readonly options: RelayClientOptions, private readonly autoReady = true) {}

  async start(): Promise<void> {
    if (this.autoReady) {
      this.options.onReady?.()
      return
    }
    await new Promise<void>((resolve) => { this.resolveStart = resolve })
  }

  ready(): void {
    this.options.onReady?.()
    this.resolveStart?.()
    this.resolveStart = null
  }

  stop(): void {
    this.stopped = true
  }

  sendAudio(lane: 'remote' | 'my', pcm: Buffer): void { this.audio.push({ lane, pcm: Buffer.from(pcm) }) }
  flush(): void {}

  emit(event: Record<string, unknown>): void {
    this.options.onEvent(event)
  }
}

const relayAttempt = (
  meetingLanguage: 'en' | 'zh-Hans' | 'ko',
  myLanguage: 'ja' | 'en' = 'ja',
  activeEpoch = 1,
  mode: 'listen' | 'consecutive' | 'simultaneous' = 'consecutive'
): RelayCloudAttemptEpoch => {
  const selection = createApplicationSelection(
    { myLanguage, meetingLanguage },
    mode,
    'relay',
    { local: true, cloud: 'relay' },
    catalogFixture
  )
  if (selection.applications.cloud.kind !== 'required') throw new Error('fixture cloud required')
  return {
    application: 'cloud',
    path: 'relay',
    activeEpoch,
    catalog: selection.catalog,
    pair: selection.pair,
    mode: selection.mode,
    directionalCapabilityIds: selection.applications.cloud.directionalCapabilityIds
  }
}

function coordinatorFixture(
  start: (input: StartSessionInput, attempt: number) => Promise<RelayStartedSessionReference>,
  fixtureOptions: {
    autoReady?: boolean
    acceptReady?: (activeEpoch: number) => boolean | Promise<boolean>
    abortAll?: () => void
    end?: (sessionId: string) => Promise<void>
    active?: () => Promise<RelaySessionReference | null>
  } = {}
): {
  coordinator: CommercialRelayCoordinator
  starts: StartSessionInput[]
  clients: FakeCoordinatorClient[]
  messages: string[]
  availability: Array<{ available: boolean; reason: string | null }>
  recovered: ReturnType<typeof vi.fn>
  readyEpochs: number[]
  failedEpochs: Array<{ activeEpoch: number; retryable: boolean }>
  gaps: Array<{ type: 'language_switch_cloud_gap'; meetingId: string; fromActiveEpoch: number; toActiveEpoch: number; lane: 'remote' | 'my' }>
  uiEvents: Array<{ type: string; runway?: unknown }>
  abortAll: ReturnType<typeof vi.fn>
  end: ReturnType<typeof vi.fn>
  active: ReturnType<typeof vi.fn>
} {
  const starts: StartSessionInput[] = []
  let attempts = 0
  const abortAll = vi.fn(() => fixtureOptions.abortAll?.())
  const end = vi.fn((sessionId: string) => fixtureOptions.end?.(sessionId) ?? Promise.resolve())
  const active = vi.fn(() => fixtureOptions.active?.() ?? Promise.resolve(null))
  const api = {
    start: vi.fn(async (input: StartSessionInput) => {
      starts.push({ ...input })
      return start(input, attempts++)
    }),
    end,
    abortAll,
    active
  }
  const clients: FakeCoordinatorClient[] = []
  const coordinator = new CommercialRelayCoordinator(
    {
      relayAccessToken: vi.fn(async () => 'test-token')
    } as unknown as CommercialController,
    {
      runtimeConfig: () => ({
        apiUrl: 'https://api.example',
        supabaseUrl: 'https://project.supabase.example',
        supabaseAnonKey: 'anon-key'
      }),
      createApi: () => api,
      createClient: (clientOptions) => {
        const client = new FakeCoordinatorClient(clientOptions, fixtureOptions.autoReady ?? true)
        clients.push(client)
        return client
      }
    }
  )
  const messages: string[] = []
  const availability: Array<{ available: boolean; reason: string | null }> = []
  const recovered = vi.fn()
  const cloudLaneStopped = vi.fn()
  const readyEpochs: number[] = []
  const failedEpochs: Array<{ activeEpoch: number; retryable: boolean }> = []
  const gaps: Array<{ type: 'language_switch_cloud_gap'; meetingId: string; fromActiveEpoch: number; toActiveEpoch: number; lane: 'remote' | 'my' }> = []
  const uiEvents: Array<{ type: string; runway?: unknown }> = []
  let sawUnavailable = false
  coordinator.setHooks({
    onMessage: (message) => messages.push(message),
    onUiEvent: (event) => uiEvents.push(event),
    onAvailability: (state) => {
      availability.push({ available: state.available, reason: state.reason })
      sawUnavailable ||= !state.available && state.reason !== null
      if (state.available && sawUnavailable) {
        sawUnavailable = false
        recovered()
      }
    },
    onCloudLaneStopped: cloudLaneStopped,
    onCloudAttemptReady: (activeEpoch) => {
      readyEpochs.push(activeEpoch)
      return fixtureOptions.acceptReady?.(activeEpoch) ?? true
    },
    onCloudAttemptFailed: (activeEpoch, _reason, retryable) => failedEpochs.push({ activeEpoch, retryable }),
    onLanguageSwitchCloudGap: (gap) => gaps.push(gap)
  })
  return {
    coordinator, starts, clients, messages, availability, recovered, cloudLaneStopped,
    readyEpochs, failedEpochs, gaps, uiEvents, abortAll, end, active
  }
}

describe('S39-10/S69-2 言語別relay STT', () => {
  const attemptFor = (meetingLanguage: string, myLanguage: string) => ({
    ...relayAttempt('en', 'ja', 1, 'listen'), pair: { meetingLanguage, myLanguage }
  } as RelayCloudAttemptEpoch)

  it('zh-Hans/jaのlistenは予約もWSも作らず、ownerの入場判定を通す', async () => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('local-stt', attemptFor('zh-Hans', 'ja'))
    await vi.waitFor(() => expect(fixture.readyEpochs).toEqual([1]))
    expect(fixture.starts).toEqual([])
    expect(fixture.clients).toEqual([])
    expect(fixture.coordinator.available()).toBe(true)
    await fixture.coordinator.stopMeeting()
    expect(fixture.coordinator.available()).toBe(false)
  })

  it('端末内→hi→端末内の交換でlisten予約を開閉する', async () => {
    const fixture = coordinatorFixture(async (_input, index) => relaySession(index + 1))
    await fixture.coordinator.startMeeting('switch-stt', attemptFor('zh-Hans', 'ja'))
    await fixture.coordinator.setCloudAttempt({ ...attemptFor('hi', 'ja'), activeEpoch: 2 })
    expect(fixture.starts).toHaveLength(1)
    expect(fixture.clients).toHaveLength(1)
    await fixture.coordinator.setCloudAttempt({ ...attemptFor('zh-Hans', 'ja'), activeEpoch: 3 })
    expect(fixture.clients[0]!.stopped).toBe(true)
    expect(fixture.end).toHaveBeenCalledWith(relaySession(1).session_id)
    expect(fixture.starts).toHaveLength(1)
    expect(fixture.readyEpochs).toEqual([1, 2, 3])
    await fixture.coordinator.stopMeeting()
  })

  it('予約不要の旧epoch入場結果は新epochを縮退させない', async () => {
    let rejectOld!: (accepted: boolean) => void
    const old = new Promise<boolean>((resolve) => { rejectOld = resolve })
    const fixture = coordinatorFixture(async () => relaySession(1), {
      acceptReady: (epoch) => epoch === 1 ? old : true
    })
    await fixture.coordinator.startMeeting('local-epochs', attemptFor('zh-Hans', 'ja'))
    await fixture.coordinator.setCloudAttempt({ ...attemptFor('zh-Hans', 'ja'), activeEpoch: 2 })
    rejectOld(false)
    await old
    await Promise.resolve()
    expect(fixture.coordinator.available()).toBe(true)
    expect(fixture.failedEpochs).toEqual([])
    await fixture.coordinator.stopMeeting()
  })

  it('予約不要でもownerが拒否した入場は利用可能にしない', async () => {
    const fixture = coordinatorFixture(async () => relaySession(1), { acceptReady: () => false })
    await fixture.coordinator.startMeeting('rejected-local-stt', attemptFor('zh-Hans', 'ja'))
    await vi.waitFor(() => expect(fixture.coordinator.available()).toBe(false))
    expect(fixture.starts).toEqual([])
    await fixture.coordinator.stopMeeting()
  })

  it.each(['consecutive', 'simultaneous'] as const)('%s音声翻訳は対応言語でもrelayを開き、字幕へSTTを混入しない', async (mode) => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('speech-translation', relayAttempt('zh-Hans', 'ja', 1, mode))
    const onEvent = vi.fn()
    const realtime = fixture.coordinator.realtimeFactory('zh', { onEvent })
    realtime.sendAudio24(new Int16Array(240).buffer)
    expect(fixture.clients[0]!.audio.map((item) => item.lane)).toEqual(['my'])
    fixture.clients[0]!.emit({ type: 'stt_result', lane: 'my', utterance_id: 'spoken', text: '会議です', is_final: true })
    expect(onEvent).toHaveBeenCalledWith({ kind: 'inputTranscript', delta: '会議です' })
    realtime.close()
    await fixture.coordinator.stopMeeting()
  })

  it.each(['remote', 'my'] as const)('%sだけhiならそのSTTだけ開き、未開設laneの結果を無視する', async (lane) => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('mixed-stt', lane === 'remote'
      ? attemptFor('hi', 'zh-Hans') : attemptFor('zh-Hans', 'hi'))
    const onEvent = vi.fn()
    const onError = vi.fn()
    const stt = await fixture.coordinator.sttProvider.start({ language: 'hi', sampleRate: 16_000, channel: lane, onEvent, onError })
    await expect(fixture.coordinator.sttProvider.start({ language: 'zh', sampleRate: 16_000,
      channel: lane === 'remote' ? 'my' : 'remote', onEvent, onError })).rejects.toThrow(/on-device/)
    stt.sendAudio(Buffer.alloc(320, 7))
    expect(fixture.clients[0]!.audio.map((item) => item.lane)).toEqual([lane])
    const event = { type: 'stt_result', session_generation: 1, utterance_id: 'u1', text: 'test', is_final: true, start_ms: 0, end_ms: 10 }
    fixture.clients[0]!.emit({ ...event, lane: lane === 'remote' ? 'my' : 'remote' })
    expect(onEvent).not.toHaveBeenCalled()
    fixture.clients[0]!.emit({ ...event, lane })
    expect(onEvent).toHaveBeenCalledOnce()
    await stt.close()
    fixture.clients[0]!.emit({ ...event, lane })
    expect(onEvent).toHaveBeenCalledOnce()
    await fixture.coordinator.stopMeeting()
  })
})

describe('S39 relay contract pure logic', () => {
  it('CORE-5: zhを含む言語ペアとmodeをStartSessionRequestへ写像する', () => {
    expect(
      buildStartSessionRequest({
        meetingId: 'meeting-zh-1',
        cloudAttempt: relayAttempt('zh-Hans', 'ja', 3, 'consecutive')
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

  it('T135/CORE-5: translation_resultはko / zhを含むCore12の全relay wire言語を受理する', () => {
    const languages = Object.values(PRODUCT_TO_WIRE_V1)
    expect(languages).toEqual(expect.arrayContaining(['ko', 'zh']))
    for (const language of languages) {
      const event = {
        type: 'translation_result',
        seq: 1,
        session_generation: 1,
        segment_id: `segment-${language}`,
        lane: 'remote',
        language,
        text: 'translated',
        done: true
      }
      expect(decodeRelayServerEvent(event)).toEqual(event)
    }
  })

  it('T135/CORE-5: translation_resultはautoと未知言語を拒否する', () => {
    for (const language of ['auto', 'xx']) {
      expect(() => decodeRelayServerEvent({
        type: 'translation_result',
        seq: 1,
        session_generation: 1,
        segment_id: `segment-${language}`,
        lane: 'remote',
        language,
        text: 'translated',
        done: true
      })).toThrow('protocol_error')
    }
  })

  it('S11-6: cloudAttemptだけからDTOを作り、auto/same/direct/不完全tupleをPOST前に拒否する', () => {
    expect(() => buildStartSessionRequest({
      meetingId: 'meeting-auto',
      cloudAttempt: { ...relayAttempt('en'), pair: { myLanguage: 'ja', meetingLanguage: 'auto' } } as never
    })).toThrow('invalid_runtime_language')
    expect(() => buildStartSessionRequest({
      meetingId: 'meeting-same',
      cloudAttempt: { ...relayAttempt('en'), pair: { myLanguage: 'ja', meetingLanguage: 'ja' } } as never
    })).toThrow('invalid_runtime_language')
    expect(() => buildStartSessionRequest({
      meetingId: 'meeting-direct',
      cloudAttempt: { ...relayAttempt('en'), path: 'direct' } as never
    })).toThrow('relay_attempt_required')
    expect(() => buildStartSessionRequest({
      meetingId: 'meeting-partial',
      cloudAttempt: { ...relayAttempt('en'), directionalCapabilityIds: ['only-one'] } as never
    })).toThrow('invalid_capability_ids')
  })

  it('S39-5: pending PCMはepoch一致だけdrainし、old drain不能gapをlaneごと1回にする', () => {
    const queue = new RelayEpochPcmQueue()
    queue.push({ activeEpoch: 1, lane: 'remote', pcm: Buffer.from('old-a') })
    queue.push({ activeEpoch: 1, lane: 'remote', pcm: Buffer.from('old-b') })
    queue.push({ activeEpoch: 1, lane: 'my', pcm: Buffer.from('old-my') })
    queue.push({ activeEpoch: 2, lane: 'remote', pcm: Buffer.from('new') })
    const first = queue.drain('meeting-a', 1, 2)
    expect(first.items.map((item) => item.pcm.toString())).toEqual(['new'])
    expect(first.gaps).toEqual([
      { type: 'language_switch_cloud_gap', meetingId: 'meeting-a', fromActiveEpoch: 1, toActiveEpoch: 2, lane: 'remote' },
      { type: 'language_switch_cloud_gap', meetingId: 'meeting-a', fromActiveEpoch: 1, toActiveEpoch: 2, lane: 'my' }
    ])
    expect(queue.drain('meeting-a', 1, 2).gaps).toEqual([])
  })

  it('replacement PCM queueはitem/byte/timeをboundedにしcapacity超過をtyped backpressureにする', () => {
    let now = 0
    const queue = new RelayEpochPcmQueue({ maxItems: 2, maxBytes: 4, maxAgeMs: 10, now: () => now })
    expect(queue.push({ activeEpoch: 1, lane: 'remote', pcm: Buffer.from([1, 2]) })).toMatchObject({ accepted: true })
    expect(queue.push({ activeEpoch: 1, lane: 'my', pcm: Buffer.from([3, 4]) })).toMatchObject({ accepted: true })
    expect(queue.push({ activeEpoch: 1, lane: 'remote', pcm: Buffer.from([5]) }))
      .toEqual({ accepted: false, reason: 'capacity', queuedItems: 2, queuedBytes: 4 })
    now = 11
    expect(queue.push({ activeEpoch: 2, lane: 'remote', pcm: Buffer.from([6]) }))
      .toEqual({ accepted: false, reason: 'expired', queuedItems: 0, queuedBytes: 0 })
    expect(queue.push({ activeEpoch: 2, lane: 'remote', pcm: Buffer.from([6]) })).toMatchObject({ accepted: true })
  })

  it('relay HTTP has an absolute Abort deadline and abortAll releases a half-open request', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal)
      return await new Promise<Response>(() => undefined)
    })
    const api = new RelaySessionApi({
      apiUrl: 'https://api.example', accessToken: async () => 'token', fetch: fetcher as typeof fetch,
      requestDeadlineMs: 25
    })
    const first = api.active()
    const firstRejected = expect(first).rejects.toThrow('connection_failed')
    await vi.advanceTimersByTimeAsync(25)
    await firstRejected
    expect(signals[0].aborted).toBe(true)

    const second = api.active()
    const secondRejected = expect(second).rejects.toThrow('connection_failed')
    await Promise.resolve(); await Promise.resolve()
    expect(fetcher).toHaveBeenCalledTimes(2)
    api.abortAll()
    await secondRejected
    expect(signals[1].aborted).toBe(true)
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
      endMs: 380,
      sessionGeneration: 2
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
    ).toEqual({
      segmentId: 'utt-zh',
      lang: 'ja',
      text: 'こんにちは',
      done: true,
      state: 'done',
      sessionGeneration: 2
    })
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

  it('S39-8: ACK済みpayloadの比較窓を有界化し、窓内replayの完全一致検証を維持する', () => {
    const tracker = new RelaySequenceTracker(3)
    for (let seq = 1; seq <= 5; seq += 1) {
      tracker.accept({
        type: 'quota_warning',
        seq,
        session_generation: 1,
        remaining_seconds: 600 - seq,
        level: 10
      })
    }
    expect(tracker.retainedPayloadCount).toBe(3)
    expect(() => tracker.accept({
      type: 'quota_warning',
      seq: 5,
      session_generation: 1,
      remaining_seconds: 0,
      level: 10
    })).toThrow('seq_integrity')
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
    expect(state).toEqual({ configured: true, available: false, reason: null })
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
  it('admission seal中のDELETE/active照合は新規処理用tokenではなくcleanup-only authorityを使う', async () => {
    const accessToken = vi.fn(async () => null)
    const cleanupAccessToken = vi.fn(async () => 'cleanup-token')
    const authorizations: string[] = []
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      authorizations.push(new Headers(init?.headers).get('authorization') ?? '')
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return new Response('null', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const api = new RelaySessionApi({
      apiUrl: 'https://api.example', accessToken, cleanupAccessToken, fetch: fetcher
    })

    await api.end('11111111-1111-4111-8111-111111111111')
    await expect(api.activeForCleanup()).resolves.toBeNull()

    expect(accessToken).not.toHaveBeenCalled()
    expect(cleanupAccessToken).toHaveBeenCalledTimes(2)
    expect(authorizations).toEqual(['Bearer cleanup-token', 'Bearer cleanup-token'])
  })

  it('S39-8: RelaySessionReferenceのprotocol_version不一致をHTTP境界で拒否する', async () => {
    const api = new RelaySessionApi({
      apiUrl: 'https://api.example',
      accessToken: vi.fn(async () => 'access-token'),
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
        session_id: '11111111-1111-4111-8111-111111111111',
        meeting_id: 'meeting-http',
        ws_url: 'wss://api.example/ws/relay',
        protocol_version: 2,
        session_generation: 1
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    })

    await expect(api.active()).rejects.toThrow('protocol_error')
  })

  it('POST /api/sessionsはBearerとIdempotency-Keyを送り、応答喪失時はactive確認後に再作成する', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: '11111111-1111-4111-8111-111111111111',
            meeting_id: 'meeting-http',
            ws_url: 'wss://api.example/ws/relay',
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
            ws_url: 'wss://api.example/ws/relay',
            protocol_version: 1,
            session_generation: 2,
            rate_card_version: 'v1',
            runway: {
              input_window_seconds: 60,
              refill_interval_seconds: 5,
              response_holds: 2,
              max_transfer_realtime_multiplier: 4
            },
            warning_thresholds: {
              pre_session_minutes: 90,
              in_session_minutes: [20, 10, 5],
              purchase_prompt: { remaining_minutes: [10], on_exhaustion: true }
            }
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
      cloudAttempt: relayAttempt('en')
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

  it('S1-2: 正規化結果のhandler成功後だけdurable delivery ACKを返す', async () => {
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      send(data: string): void { this.sent.push(data) }
      close(): void {}
    }
    const socket = new FakeSocket()
    const handled: string[] = []
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws',
        ws_url: 'wss://relay.example/ws/relay',
        protocol_version: 1,
        session_generation: 3
      },
      accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => socket,
      onEvent: (event) => { handled.push(String(event.type)) },
      onUnavailable: vi.fn()
    })
    const starting = client.start()
    await vi.waitFor(() => expect(socket.listenerCount('message')).toBe(1))
    socket.emit('open')
    socket.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c', meeting_id: 'meeting-ws',
      session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    await starting
    socket.emit('message', JSON.stringify({
      type: 'translation_result', seq: 1, session_generation: 4,
      segment_id: 'segment-1', lane: 'remote', language: 'ja', text: '結果', done: true
    }))
    socket.emit('message', JSON.stringify({
      type: 'delivery_challenge', seq: 2, session_generation: 4,
      usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
      usage_generation: 4, applies_to_seq: 1, provided_duration_ms: 1200
    }))

    expect(handled).toEqual(['translation_result'])
    expect(socket.sent.map((wire) => JSON.parse(wire))).toContainEqual({
      type: 'delivery_ack',
      usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
      usage_generation: 4,
      seq: 1,
      provided_duration_ms: 1200
    })
    client.stop()
  })

  it('S1-2: reconnect後の旧generation challengeも処理済み結果へexact ACKする', async () => {
    vi.useFakeTimers()
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      send(data: string): void { this.sent.push(data) }
      close(): void {}
    }
    const sockets: FakeSocket[] = []
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws', ws_url: 'wss://relay.example/ws/relay',
        protocol_version: 1, session_generation: 3
      },
      accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      reconnectBaseMs: 100,
      onEvent: vi.fn(), onUnavailable: vi.fn()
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
    sockets[0]!.emit('message', JSON.stringify({
      type: 'translation_result', seq: 1, session_generation: 4,
      segment_id: 'segment-1', lane: 'remote', language: 'ja', text: '結果', done: true
    }))
    expect(sockets[0]!.sent.map((wire) => JSON.parse(wire))).toContainEqual({ type: 'ack', seq: 1 })

    sockets[0]!.emit('close', 1012, Buffer.from('reconnect'))
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    sockets[1]!.emit('open')
    sockets[1]!.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c', meeting_id: 'meeting-ws',
      session_generation: 5, last_acked_seq: 1, replay_from_seq: 2,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    sockets[1]!.emit('message', JSON.stringify({
      type: 'delivery_challenge', seq: 2, session_generation: 4,
      usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
      usage_generation: 4, applies_to_seq: 1, provided_duration_ms: 1200
    }))
    expect(sockets[1]!.sent.map((wire) => JSON.parse(wire))).toContainEqual({
      type: 'delivery_ack',
      usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
      usage_generation: 4, seq: 1, provided_duration_ms: 1200
    })
    client.stop()
    vi.useRealTimers()
  })

  it('S1-2: handler throwと未処理seqはdelivery ACK 0にする', async () => {
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      readonly closes: Array<{ code?: number; reason?: string }> = []
      send(data: string): void { this.sent.push(data) }
      close(code?: number, reason?: string): void { this.closes.push({ code, reason }) }
    }
    const session = {
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
      meeting_id: 'meeting-ws', ws_url: 'wss://relay.example/ws/relay',
      protocol_version: 1 as const, session_generation: 3
    }
    const ready = (socket: FakeSocket): void => {
      socket.emit('open')
      socket.emit('message', JSON.stringify({
        type: 'session_ready', protocol_version: 1,
        session_id: session.session_id, meeting_id: session.meeting_id,
        session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
        lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
      }))
    }

    const unknownSocket = new FakeSocket()
    const unknown = new RelayClient({
      session: { ...session }, accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => unknownSocket, onEvent: vi.fn(), onUnavailable: vi.fn()
    })
    const unknownStart = unknown.start()
    await vi.waitFor(() => expect(unknownSocket.listenerCount('message')).toBe(1))
    ready(unknownSocket)
    await unknownStart
    unknownSocket.emit('message', JSON.stringify({
      type: 'delivery_challenge', seq: 1, session_generation: 4,
      usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
      usage_generation: 4, applies_to_seq: 99, provided_duration_ms: 1200
    }))
    expect(unknownSocket.sent.map((wire) => JSON.parse(wire)))
      .not.toContainEqual(expect.objectContaining({ type: 'delivery_ack' }))
    unknown.stop()

    const throwingSocket = new FakeSocket()
    const throwing = new RelayClient({
      session: { ...session }, accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => throwingSocket,
      onEvent: () => { throw new Error('renderer delivery failed') },
      onUnavailable: vi.fn()
    })
    const throwingStart = throwing.start()
    await vi.waitFor(() => expect(throwingSocket.listenerCount('message')).toBe(1))
    ready(throwingSocket)
    await throwingStart
    throwingSocket.emit('message', JSON.stringify({
      type: 'translation_result', seq: 1, session_generation: 4,
      segment_id: 'segment-1', lane: 'remote', language: 'ja', text: '結果', done: true
    }))
    expect(throwingSocket.sent.map((wire) => JSON.parse(wire)))
      .not.toContainEqual(expect.objectContaining({ type: 'delivery_ack' }))
    expect(throwingSocket.closes).toContainEqual({ code: 4403, reason: 'seq_integrity' })
  })

  it('S39-8: 必須textを欠くstt_resultは配送せずprotocol failureへ倒す', async () => {
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      readonly closes: Array<{ code?: number; reason?: string }> = []
      send(data: string): void { this.sent.push(data) }
      close(code?: number, reason?: string): void { this.closes.push({ code, reason }) }
    }
    const socket = new FakeSocket()
    const onEvent = vi.fn()
    const onUnavailable = vi.fn()
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws',
        ws_url: 'wss://api.example/ws/relay',
        protocol_version: 1,
        session_generation: 3
      },
      apiUrl: 'https://api.example',
      accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => socket,
      onEvent,
      onUnavailable
    })
    const starting = client.start()
    await vi.waitFor(() => expect(socket.listenerCount('message')).toBe(1))
    socket.emit('open')
    socket.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c', meeting_id: 'meeting-ws',
      session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    await starting

    socket.emit('message', JSON.stringify({
      type: 'stt_result', seq: 1, session_generation: 4,
      utterance_id: 'utt-missing-text', lane: 'remote', is_final: true, start_ms: 0
    }))

    expect(onEvent).not.toHaveBeenCalled()
    expect(onUnavailable).toHaveBeenCalledWith('protocol_error')
    expect(socket.closes).toContainEqual({ code: 4403, reason: 'seq_integrity' })
  })

  it.each([
    ['平文http', 'http://api.example/ws/relay'],
    ['別origin', 'wss://attacker.example/ws/relay']
  ])('S39-8: %sのws_urlへBearer付き接続を開始しない', async (_label, wsUrl) => {
    const socketFactory = vi.fn()
    const onUnavailable = vi.fn()
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws',
        ws_url: wsUrl,
        protocol_version: 1,
        session_generation: 3
      },
      apiUrl: 'https://api.example',
      accessToken: vi.fn(async () => 'access-token'),
      socketFactory,
      onEvent: vi.fn(),
      onUnavailable
    })

    await expect(client.start()).rejects.toThrow('invalid_relay_ws_url')
    expect(socketFactory).not.toHaveBeenCalled()
    expect(onUnavailable).toHaveBeenCalledWith('protocol_error')
  })

  it('S39-8: 切断中audio queueはbyte上限でoldest-dropし、欠落seqをgap記録する', async () => {
    class FakeSocket extends EventEmitter implements RelaySocketLike {
      readyState = 1
      readonly OPEN = 1
      readonly sent: string[] = []
      send(data: string): void { this.sent.push(data) }
      close(): void {}
    }
    const socket = new FakeSocket()
    const gaps: unknown[] = []
    const client = new RelayClient({
      session: {
        session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
        meeting_id: 'meeting-ws',
        ws_url: 'wss://api.example/ws/relay',
        protocol_version: 1,
        session_generation: 3
      },
      apiUrl: 'https://api.example',
      accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => socket,
      maxQueuedAudioBytes: 4,
      onAudioQueueGap: (gap) => gaps.push(gap),
      onEvent: vi.fn(),
      onUnavailable: vi.fn()
    })
    client.sendAudio('remote', Buffer.from([0, 1]))
    client.sendAudio('my', Buffer.from([2, 3]))
    client.sendAudio('remote', Buffer.from([4, 5]))
    expect(gaps).toEqual([{
      type: 'relay_audio_queue_gap',
      meetingId: 'meeting-ws',
      fromAudioSeq: 0,
      toAudioSeq: 0,
      lanes: ['remote'],
      droppedBytes: 2
    }])

    const starting = client.start()
    await vi.waitFor(() => expect(socket.listenerCount('message')).toBe(1))
    socket.emit('open')
    socket.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c', meeting_id: 'meeting-ws',
      session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    await starting
    const audio = socket.sent.map((message) => JSON.parse(message)).filter((message) => message.type === 'audio')
    expect(audio.map((message) => message.seq)).toEqual([1, 2])
    expect(audio.reduce((bytes, message) => bytes + Buffer.from(message.data, 'base64').byteLength, 0)).toBe(4)
    client.stop()
  })
})

describe('S11-6/S11-7 relay activeEpoch transaction', () => {
  it('Commercial UI previewは本番と同じready capability chainを外部effect 0で通る', async () => {
    const coordinator = createEffectZeroCommercialRelay({} as CommercialController)
    const readyEpochs: number[] = []
    coordinator.setHooks({
      onMessage: () => undefined,
      onUiEvent: () => undefined,
      onAvailability: () => undefined,
      onCloudLaneStopped: () => undefined,
      onCloudAttemptReady: (activeEpoch) => {
        readyEpochs.push(activeEpoch)
        return true
      }
    })

    expect(coordinator.configured()).toBe(true)
    await expect(coordinator.startMeeting(
      'meeting-preview', relayAttempt('en', 'ja', 71)
    )).resolves.toBe(true)
    await vi.waitFor(() => expect(coordinator.available()).toBe(true))
    expect(readyEpochs).toEqual([71])

    await expect(coordinator.stopMeeting()).resolves.toMatchObject({
      kind: 'relay_cleanup_verified', meetingId: 'meeting-preview'
    })
    expect(coordinator.available()).toBe(false)
  })

  it('会議終了はDELETE receiptの失敗を握り潰さず、同じsession identityで再試行できる', async () => {
    let deletionAvailable = false
    const fixture = coordinatorFixture(
      async (_input, attempt) => relaySession(attempt + 1),
      {
        end: async () => {
          if (!deletionAvailable) throw new Error('delete-receipt-unavailable')
        }
      }
    )
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))

    await expect(fixture.coordinator.stopMeeting()).rejects.toThrow('delete-receipt-unavailable')
    deletionAvailable = true
    await expect(fixture.coordinator.stopMeeting()).resolves.toEqual({
      kind: 'relay_cleanup_verified',
      meetingId: 'meeting-topup',
      endedSessionIds: ['00000000-0000-4000-8000-000000000001']
    })
    expect(fixture.end).toHaveBeenCalledTimes(2)
  })

  it('会議終了は手元のsessionに加えserver-authoritative active reservationも照合する', async () => {
    const hidden = {
      ...relaySession(77),
      session_id: '00000000-0000-4000-8000-000000000077'
    }
    const fixture = coordinatorFixture(
      async (_input, attempt) => relaySession(attempt + 1),
      { active: async () => hidden }
    )
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))

    await expect(fixture.coordinator.stopMeeting()).resolves.toEqual({
      kind: 'relay_cleanup_verified',
      meetingId: 'meeting-topup',
      endedSessionIds: [
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000077'
      ]
    })
  })

  it('Local/OFFは進行中POSTをabortし、late 201のDELETE receiptまで完了しない', async () => {
    const startResult = deferred<RelayStartedSessionReference>()
    const endReceipt = deferred<void>()
    const fixture = coordinatorFixture(
      async () => startResult.promise,
      { end: async () => endReceipt.promise }
    )
    const starting = fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    await vi.waitFor(() => expect(fixture.starts).toHaveLength(1))

    let localSettled = false
    const local = fixture.coordinator.setCloudAttempt(null).then((result) => {
      localSettled = true
      return result
    })
    expect(fixture.abortAll).toHaveBeenCalledOnce()

    // Simulate a server commit whose 201 crossed the client-side abort.
    startResult.resolve(relaySession(1))
    await vi.waitFor(() => expect(fixture.end).toHaveBeenCalledWith(relaySession(1).session_id))
    expect(localSettled).toBe(false)

    endReceipt.resolve()
    await expect(starting).resolves.toBe(false)
    await expect(local).resolves.toBe(false)
    expect(localSettled).toBe(true)
    expect(fixture.active).toHaveBeenCalledOnce()
    expect(fixture.coordinator.currentCloudAttempt()).toBeNull()
  })

  it('abortで201を失った場合もserver activeを再照合して残存reservationを閉じる', async () => {
    const startResult = deferred<RelayStartedSessionReference>()
    const residual = relaySession(9)
    const fixture = coordinatorFixture(
      async () => startResult.promise,
      {
        abortAll: () => startResult.reject(new Error('client-aborted')),
        active: async () => residual
      }
    )
    const starting = fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    await vi.waitFor(() => expect(fixture.starts).toHaveLength(1))

    const local = fixture.coordinator.setCloudAttempt(null)
    await expect(starting).resolves.toBe(false)
    await expect(local).resolves.toBe(false)

    expect(fixture.active).toHaveBeenCalledOnce()
    expect(fixture.end).toHaveBeenCalledWith(residual.session_id)
  })

  it('Q20: current meetingのrate/runwayを複製固定し、次meetingだけ新versionを表示する', async () => {
    let sourceRunway = { ...runway }
    const fixture = coordinatorFixture(async (_input, attempt) => ({
      ...relaySession(attempt + 1), runway: sourceRunway
    }))
    await fixture.coordinator.startMeeting('meeting-rate-v1', relayAttempt('en'))
    const first = fixture.uiEvents.find((event) => event.type === 'runway_snapshot')?.runway as typeof runway
    expect(first.rateCardVersion).toBe('rate-v1')
    expect(Object.isFrozen(first)).toBe(true)

    sourceRunway.rateCardVersion = 'mutated-outside-session'
    expect(first.rateCardVersion).toBe('rate-v1')

    await fixture.coordinator.stopMeeting()
    sourceRunway = { ...runway, rateCardVersion: 'rate-v2', inputWindowSeconds: 75 }
    await fixture.coordinator.startMeeting('meeting-rate-v2', relayAttempt('en', 'ja', 1))
    const snapshots = fixture.uiEvents.filter((event) => event.type === 'runway_snapshot')
    expect(snapshots.map((event) => (event.runway as typeof runway).rateCardVersion)).toEqual(['rate-v1', 'rate-v2'])
    expect((snapshots.at(-1)?.runway as typeof runway).inputWindowSeconds).toBe(75)
  })

  it('Q20: logical replacementがcurrent meetingのrate/runwayを差し替えるとsessionを閉じてfail-closedにする', async () => {
    const fixture = coordinatorFixture(async (_input, attempt) => ({
      ...relaySession(attempt + 1),
      runway: attempt === 0 ? runway : { ...runway, rateCardVersion: 'rate-v2' }
    }))
    await fixture.coordinator.startMeeting('meeting-pinned', relayAttempt('en', 'ja', 1))
    await expect(fixture.coordinator.setCloudAttempt(relayAttempt('ko', 'ja', 2))).resolves.toBe(false)
    const snapshots = fixture.uiEvents.filter((event) => event.type === 'runway_snapshot')
    expect(snapshots).toHaveLength(1)
    expect((snapshots[0]!.runway as typeof runway).rateCardVersion).toBe('rate-v1')
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'protocol_error' })
  })

  it('201では復帰せずcurrent WS readyだけを適用し、rapid A/Bのstale readyを無視する', async () => {
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1), { autoReady: false })
    const a = relayAttempt('en', 'ja', 1)
    const b = relayAttempt('ko', 'ja', 2, 'consecutive')
    const startingA = fixture.coordinator.startMeeting('meeting-topup', a)
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(1))
    expect(fixture.coordinator.available()).toBe(false)

    const switchingB = fixture.coordinator.setCloudAttempt(b)
    fixture.clients[0]!.ready()
    await startingA
    expect(fixture.readyEpochs).toEqual([])
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(2))
    expect(fixture.starts.map((input) => input.cloudAttempt.activeEpoch)).toEqual([1, 2])
    fixture.clients[1]!.ready()
    await switchingB
    expect(fixture.readyEpochs).toEqual([2])
    expect(fixture.coordinator.currentCloudAttempt()).toEqual(b)
  })

  it('terminal failureはcurrent attemptとretryを破棄し、後着ready/10分後のPOSTを復活させない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => { throw new Error('frozen') })
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    expect(fixture.failedEpochs).toEqual([{ activeEpoch: 1, retryable: false }])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(1)
    expect(fixture.readyEpochs).toEqual([])
  })

  it('meeting終了はattempt/PCM/timerを失効させ、次meetingはe1の別namespaceになる', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    expect(fixture.uiEvents).toContainEqual({ type: 'runway_snapshot', runway })
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    await fixture.coordinator.stopMeeting()
    expect(fixture.coordinator.currentCloudAttempt()).toBeNull()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(1)
    await fixture.coordinator.startMeeting('meeting-next', relayAttempt('ko', 'ja', 1))
    expect(fixture.starts.at(-1)?.cloudAttempt.activeEpoch).toBe(1)
  })

  it('required laneの外部quota失敗はPCM/flush権限を同期的に失効させる', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    const stt = await fixture.coordinator.sttProvider.start({
      language: 'hi',
      sampleRate: 16_000,
      channel: 'remote',
      onEvent: vi.fn(),
      onError: vi.fn()
    })
    stt.sendAudio(Buffer.from('before'))
    expect(fixture.clients[0]!.audio).toHaveLength(1)

    fixture.coordinator.stopForExternalFailure('quota_exhausted')
    stt.sendAudio(Buffer.from('after'))
    stt.flush()

    expect(fixture.clients[0]!.stopped).toBe(true)
    expect(fixture.clients[0]!.audio).toHaveLength(1)
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'quota_exhausted' })
    expect(fixture.cloudLaneStopped).toHaveBeenCalledWith('quota_exhausted', 'automatic')

    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.starts).toHaveLength(2)
    expect(fixture.starts[1]?.cloudAttempt.activeEpoch).toBe(1)
  })

  it('required laneの外部forbidden失敗はquota retryを開始しない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-policy-stop', relayAttempt('en'))

    fixture.coordinator.stopForExternalFailure('forbidden')
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(fixture.starts).toHaveLength(1)
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'forbidden' })
    // AP-94 (C-3): forbidden は再試行 timer が無い=利用者操作で再入場
    expect(fixture.cloudLaneStopped).toHaveBeenCalledWith('forbidden', 'none')
  })

  it('old epoch PCMはnew ready clientへ送らず、AudioJournalと別ownerのlocal gapを1回だけ上げる', async () => {
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1), { autoReady: false })
    const starting = fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en', 'ja', 1))
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(1))
    fixture.clients[0]!.ready()
    await starting
    const oldStt = await fixture.coordinator.sttProvider.start({
      language: 'hi',
      sampleRate: 16_000,
      channel: 'remote',
      onEvent: vi.fn(),
      onError: vi.fn()
    })
    const switching = fixture.coordinator.setCloudAttempt(relayAttempt('ko', 'ja', 2))
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(2))
    oldStt.sendAudio(Buffer.from('old'))
    fixture.clients[1]!.ready()
    await switching
    expect(fixture.clients[1]!.audio).toEqual([])
    expect(fixture.gaps).toEqual([
      { type: 'language_switch_cloud_gap', meetingId: 'meeting-topup', fromActiveEpoch: 1, toActiveEpoch: 2, lane: 'remote' }
    ])
    fixture.clients[1]!.ready()
    expect(fixture.gaps).toHaveLength(1)
    await oldStt.close()
  })

  it('transport ready後もprocessing ownerがeffect capabilityを受理するまでPCMを送信しない', async () => {
    let accept!: (value: boolean) => void
    const accepted = new Promise<boolean>((resolve) => { accept = resolve })
    const fixture = coordinatorFixture(
      async () => relaySession(1),
      { autoReady: false, acceptReady: () => accepted }
    )
    const starting = fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(1))
    fixture.clients[0]!.ready()
    await starting
    const stt = await fixture.coordinator.sttProvider.start({
      language: 'hi',
      sampleRate: 16_000,
      channel: 'remote',
      onEvent: vi.fn(),
      onError: vi.fn()
    })
    stt.sendAudio(Buffer.from('held'))
    expect(fixture.clients[0]!.audio).toEqual([])

    accept(true)
    await vi.waitFor(() => expect(fixture.clients[0]!.audio).toHaveLength(1))
    expect(fixture.clients[0]!.audio[0]!.pcm.toString()).toBe('held')
    await stt.close()
  })

  it('processing ownerが拒否した遅延readyはPCMを破棄しclientを停止する', async () => {
    const fixture = coordinatorFixture(
      async () => relaySession(1),
      { autoReady: false, acceptReady: () => false }
    )
    const starting = fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    await vi.waitFor(() => expect(fixture.clients).toHaveLength(1))
    fixture.clients[0]!.ready()
    await starting
    await vi.waitFor(() => expect(fixture.clients[0]!.stopped).toBe(true))
    expect(fixture.clients[0]!.audio).toEqual([])
    expect(fixture.coordinator.available()).toBe(false)
  })

  it('T102 retryは毎回controllerがcurrentとして渡したattemptを取得し、null後はPOST 0にする', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    const a = relayAttempt('en', 'ja', 1)
    const b = relayAttempt('zh-Hans', 'ja', 2, 'consecutive')
    await fixture.coordinator.startMeeting('meeting-topup', a)
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.starts.at(-1)?.cloudAttempt).toEqual(a)
    await fixture.coordinator.setCloudAttempt(b)
    expect(fixture.starts.at(-1)?.cloudAttempt).toEqual(b)
    fixture.clients.at(-1)!.emit({ type: 'quota_exhausted', seq: 2, session_generation: 3 })
    await fixture.coordinator.setCloudAttempt(null)
    const count = fixture.starts.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(count)
  })
})

describe('S39-6 会議中チャージ復帰', () => {
  it('接続断の後、unavailableのまま利用枠停止へ変わっても停止理由を再通知する', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-reason-transition', relayAttempt('en'))

    fixture.clients[0]!.emit({ type: 'session_ended', reason: 'heartbeat_lost' })
    fixture.clients[0]!.emit({ type: 'session_ended', reason: 'quota_exhausted' })

    expect(fixture.cloudLaneStopped.mock.calls.map(([reason]) => reason)).toEqual([
      'connection_failed',
      'quota_exhausted'
    ])
  })

  it('S39-7: credited wakeは30秒timerをsingle-flightで前倒しし、同じattemptを使う', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    const current = relayAttempt('zh-Hans', 'en')
    await fixture.coordinator.startMeeting('meeting-topup', current)
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })

    expect(await fixture.coordinator.wakeQuotaRecovery(current)).toBe(true)
    expect(fixture.starts).toEqual([
      { meetingId: 'meeting-topup', cloudAttempt: current },
      { meetingId: 'meeting-topup', cloudAttempt: current }
    ])
    expect(await fixture.coordinator.wakeQuotaRecovery(current)).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.starts).toHaveLength(2)
  })

  it('S39-7: non-quota/current不一致/null/meeting終了はcredited wakeでPOSTしない', async () => {
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    const current = relayAttempt('en', 'ja', 1)
    await fixture.coordinator.startMeeting('meeting-topup', current)
    expect(await fixture.coordinator.wakeQuotaRecovery(current)).toBe(false)
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    expect(await fixture.coordinator.wakeQuotaRecovery(null)).toBe(false)
    expect(await fixture.coordinator.wakeQuotaRecovery(relayAttempt('ko', 'ja', 2))).toBe(false)
    await fixture.coordinator.stopMeeting()
    expect(await fixture.coordinator.wakeQuotaRecovery(current)).toBe(false)
    expect(fixture.starts).toHaveLength(1)
  })

  it('quota_exhausted後、初回30秒でlogical session再作成を発火する', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))

    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fixture.starts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.starts).toHaveLength(2)
  })

  it('再作成成功のreadyでavailabilityとListen復帰フックが戻り、復帰通知は1回だけになる', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))

    fixture.clients[0]!.emit({ type: 'session_ended', reason: 'quota_exhausted' })
    await vi.advanceTimersByTimeAsync(30_000)

    expect(fixture.availability.at(-1)).toEqual({ available: true, reason: null })
    expect(fixture.recovered).toHaveBeenCalledTimes(1)
  })

  it('insufficient_balanceが続く間も30秒→60秒→120秒で無期限再試行し、縮退通知を増やさない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => {
      if (attempt === 0) return relaySession(1)
      throw new Error('insufficient_balance')
    })
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))

    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    await vi.advanceTimersByTimeAsync(30_000 + 60_000 + 120_000 + 120_000)

    expect(fixture.starts).toHaveLength(5)
    expect(fixture.messages.filter((message) => message.includes('クラウド利用枠を使い切った'))).toHaveLength(1)
    expect(fixture.recovered).not.toHaveBeenCalled()
  })

  it('meeting終了で枯渇再試行タイマーを止め、次会議へ持ち越さない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })

    await fixture.coordinator.stopMeeting()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(1)

    await fixture.coordinator.startMeeting('meeting-next', relayAttempt('en'))
    expect(fixture.starts).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(2)
  })

  it('forbidden・frozen・契約上retry不可の4403はsession再作成しない', async () => {
    vi.useFakeTimers()
    for (const reason of ['forbidden', 'frozen']) {
      const fixture = coordinatorFixture(async () => {
        throw new Error(reason)
      })
      await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('en'))
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(fixture.starts, reason).toHaveLength(1)
      fixture.coordinator.dispose()
    }
    expect(decideRelaySessionRetry('forbidden')).toBe('stop')
    expect(decideRelaySessionRetry('frozen')).toBe('stop')
    for (const reason of ['not_found', 'forbidden', 'seq_integrity']) {
      expect(decideRelayClose(4403, reason), reason).toBe('stop')
    }
  })

  it('CORE-5: zhを含む非既定ペアを復帰後のsession再作成にも維持する', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async (_input, attempt) => relaySession(attempt + 1))
    await fixture.coordinator.startMeeting('meeting-topup', relayAttempt('zh-Hans', 'en'))

    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    await vi.advanceTimersByTimeAsync(30_000)

    expect(fixture.starts).toEqual([
      { meetingId: 'meeting-topup', cloudAttempt: relayAttempt('zh-Hans', 'en') },
      { meetingId: 'meeting-topup', cloudAttempt: relayAttempt('zh-Hans', 'en') }
    ])
  })
})

describe('S66-3 AsyncAPI degraded: 上限/予約失敗は入場後blockerへ、recoveredで同一generationのまま再入場する', () => {
  const degradedEvent = (reason: string, seq = 1) => ({ type: 'degraded', seq, session_generation: 1, reason })

  it('degradedはreplayable契約で復号され、未知reasonはprotocol_errorになる', () => {
    for (const reason of ['ceiling', 'exposure_gate', 'reserve_failed', 'backpressure', 'recovered']) {
      expect(decodeRelayServerEvent(degradedEvent(reason))).toEqual(degradedEvent(reason))
    }
    expect(() => decodeRelayServerEvent(degradedEvent('overload'))).toThrow('protocol_error')
    expect(() => decodeRelayServerEvent({ type: 'degraded', session_generation: 1, reason: 'ceiling' })).toThrow('protocol_error')
    expect(relayDegradedReasonToUnavailable('ceiling')).toBe('cost_ceiling')
    expect(relayDegradedReasonToUnavailable('exposure_gate')).toBe('exposure_gate')
    expect(relayDegradedReasonToUnavailable('reserve_failed')).toBe('reserve_failed')
    expect(relayDegradedReasonToUnavailable('backpressure')).toBe('backpressure')
  })

  it("relay理由→Cloud縮退理由の写像は1箇所で、exposure_gateは既存のceiling理由へ畳む", () => {
    expect(boostDegradedReasonForRelay('cost_ceiling')).toBe('cost_ceiling')
    expect(boostDegradedReasonForRelay('exposure_gate')).toBe('cost_ceiling')
    expect(boostDegradedReasonForRelay('reserve_failed')).toBe('reserve_failed')
    expect(boostDegradedReasonForRelay('quota_exhausted')).toBe('quota_exhausted')
    expect(boostDegradedReasonForRelay('forbidden')).toBe('account_blocked')
    expect(boostDegradedReasonForRelay('connection_failed')).toBe('connection_failed')
    expect(boostDegradedReasonForRelay('stale_token')).toBe('connection_failed')
    expect(boostDegradedReasonForRelay('protocol_error')).toBe('service_unavailable')
    expect(boostDegradedReasonForRelay('backpressure')).toBe('service_unavailable')
  })

  it.each([
    ['ceiling', 'cost_ceiling'],
    ['exposure_gate', 'exposure_gate'],
    ['reserve_failed', 'reserve_failed'],
    ['backpressure', 'backpressure']
  ] as const)('degraded(%s)はclientを止めずlaneを端末内へ倒し、blocker理由%sを通知する(CORE-2)', async (wire, reason) => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-degraded', relayAttempt('zh-Hans'))
    const onError = vi.fn()
    const stt = await fixture.coordinator.sttProvider.start({
      language: 'hi',
      sampleRate: 16_000, channel: 'remote', onEvent: vi.fn(), onError
    })
    stt.sendAudio(Buffer.from('before'))

    fixture.clients[0]!.emit(degradedEvent(wire))

    // The logical session stays alive: reserved runway keeps flowing server-side.
    expect(fixture.clients[0]!.stopped).toBe(false)
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason })
    // AP-94 (C-3): server degraded は recovered を server が出す=automatic
    expect(fixture.cloudLaneStopped).toHaveBeenCalledWith(reason, 'automatic')
    expect(fixture.failedEpochs.at(-1)).toEqual({ activeEpoch: 1, retryable: true })
    // The lane is told to fail over (S61 on-device fallback); audio after that is not sent to relay.
    expect(onError).toHaveBeenCalledTimes(1)
    stt.sendAudio(Buffer.from('after'))
    expect(fixture.clients[0]!.audio).toHaveLength(1)
    expect(fixture.messages.at(-1)).toMatch(/端末内|ローカル/u)
    // No session recreation timer: recovery is server-announced.
    expect(fixture.starts).toHaveLength(1)
  })

  it('recoveredは同じclient/generationで再入場を要求し、縮退していないときはno-opになる', async () => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-recover', relayAttempt('ko'))
    expect(fixture.readyEpochs).toEqual([1])
    const availabilityBefore = fixture.availability.length

    fixture.clients[0]!.emit(degradedEvent('recovered', 1))
    expect(fixture.availability).toHaveLength(availabilityBefore)
    expect(fixture.readyEpochs).toEqual([1])

    fixture.clients[0]!.emit(degradedEvent('ceiling', 2))
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'cost_ceiling' })
    fixture.clients[0]!.emit(degradedEvent('recovered', 3))
    await vi.waitFor(() => expect(fixture.readyEpochs).toEqual([1, 1]))
    expect(fixture.availability.at(-1)).toEqual({ available: true, reason: null })
    expect(fixture.recovered).toHaveBeenCalledTimes(1)
    expect(fixture.clients[0]!.stopped).toBe(false)
    expect(fixture.starts).toHaveLength(1)
  })

  it('recoveredは接続断や利用枠停止の縮退を上書きしない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-recover-quota', relayAttempt('en'))
    fixture.clients[0]!.emit({ type: 'quota_exhausted', seq: 1, session_generation: 1 })
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'quota_exhausted' })
    fixture.clients[0]!.emit(degradedEvent('recovered', 2))
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'quota_exhausted' })
    expect(fixture.readyEpochs).toEqual([1])
  })
})

describe('S39-11 stop時のdelivery challenge drain(load-audit deviation 4)', () => {
  class FakeSocket extends EventEmitter implements RelaySocketLike {
    readyState = 1
    readonly OPEN = 1
    readonly sent: string[] = []
    readonly closes: Array<{ code?: number; reason?: string }> = []
    send(data: string): void { this.sent.push(data) }
    close(code?: number, reason?: string): void { this.closes.push({ code, reason }) }
    types(): string[] { return this.sent.map((wire) => String(JSON.parse(wire).type)) }
  }
  const session = {
    session_id: '9d2ad347-f7e4-4305-a35f-e01417ad931c',
    meeting_id: 'meeting-drain', ws_url: 'wss://relay.example/ws/relay',
    protocol_version: 1 as const, session_generation: 3
  }
  const challenge = (appliesTo: number, seq: number) => ({
    type: 'delivery_challenge', seq, session_generation: 4,
    usage_event_id: '87e9d97b-3dd7-4d53-9a6d-d46f6a3ac432',
    usage_generation: 4, applies_to_seq: appliesTo, provided_duration_ms: 1200
  })
  const finalResult = (seq: number) => ({
    type: 'translation_result', seq, session_generation: 4,
    segment_id: `segment-${seq}`, lane: 'remote', language: 'ja', text: '結果', done: true
  })

  async function readyClient(options: Partial<RelayClientOptions> = {}) {
    const socket = new FakeSocket()
    const drained: Array<{ acked: number; waitedMs: number; timedOut: boolean }> = []
    const client = new RelayClient({
      session: { ...session }, accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => socket, onEvent: vi.fn(), onUnavailable: vi.fn(),
      onStopDrained: (summary) => drained.push(summary),
      ...options
    })
    const starting = client.start()
    await vi.waitFor(() => expect(socket.listenerCount('message')).toBe(1))
    socket.emit('open')
    socket.emit('message', JSON.stringify({
      type: 'session_ready', protocol_version: 1,
      session_id: session.session_id, meeting_id: session.meeting_id,
      session_generation: 4, last_acked_seq: 0, replay_from_seq: 1,
      lease_ttl_seconds: 180, heartbeat_timeout_seconds: 300
    }))
    await starting
    return { socket, client, drained }
  }

  afterEach(() => vi.useRealTimers())

  it('処理済み結果へのchallengeが飛行中ならackしてからstopを送り、socketは静穏window後に閉じる', async () => {
    vi.useFakeTimers()
    const { socket, client, drained } = await readyClient()
    socket.emit('message', JSON.stringify(finalResult(1)))
    client.stop()
    expect(socket.types()).not.toContain('stop')
    expect(socket.closes).toEqual([])

    socket.emit('message', JSON.stringify(challenge(1, 2)))
    const types = socket.types()
    expect(types).toContain('delivery_ack')
    expect(types).not.toContain('stop')
    await vi.advanceTimersByTimeAsync(250)
    expect(socket.types().slice(-1)).toEqual(['stop'])
    expect(socket.types().indexOf('delivery_ack')).toBeLessThan(socket.types().indexOf('stop'))
    expect(socket.closes).toEqual([{ code: 1000, reason: 'normal' }])
    expect(drained).toEqual([{ acked: 1, waitedMs: 250, timedOut: false }])
  })

  it('何も届かなければ静穏windowだけ待ってstopし、eventが続いても1.5秒で必ずstopする(有界)', async () => {
    vi.useFakeTimers()
    const quiet = await readyClient()
    quiet.client.stop()
    await vi.advanceTimersByTimeAsync(249)
    expect(quiet.socket.types()).not.toContain('stop')
    await vi.advanceTimersByTimeAsync(1)
    expect(quiet.socket.types().slice(-1)).toEqual(['stop'])
    expect(quiet.drained).toEqual([{ acked: 0, waitedMs: 250, timedOut: false }])

    const busy = await readyClient()
    busy.client.stop()
    for (let tick = 0; tick < 20; tick += 1) {
      await vi.advanceTimersByTimeAsync(100)
      busy.socket.emit('message', JSON.stringify({
        type: 'stt_result', seq: tick + 1, session_generation: 4, utterance_id: `u${tick}`,
        lane: 'remote', text: 'partial', is_final: false, start_ms: tick
      }))
    }
    expect(busy.socket.types().filter((type) => type === 'stop')).toHaveLength(1)
    expect(busy.drained).toEqual([{ acked: 0, waitedMs: 1_500, timedOut: true }])
    expect(busy.socket.closes).toEqual([{ code: 1000, reason: 'normal' }])
  })

  it('drain中は音声/flushを送らず、stop要求後に届いた結果はackの根拠にしない(受領者が居ない結果を課金しない)', async () => {
    vi.useFakeTimers()
    const { socket, client } = await readyClient()
    client.stop()
    client.sendAudio('remote', Buffer.from([0, 0]))
    client.flush('remote')
    expect(socket.types()).not.toContain('audio')
    expect(socket.types()).not.toContain('flush')

    socket.emit('message', JSON.stringify(finalResult(1)))
    socket.emit('message', JSON.stringify(challenge(1, 2)))
    expect(socket.types()).toContain('ack')
    expect(socket.types()).not.toContain('delivery_ack')
    await vi.advanceTimersByTimeAsync(250)
    expect(socket.types().slice(-1)).toEqual(['stop'])
  })

  it('drain中にserverが閉じたら再接続せず即終端し、stopを二重送信しない', async () => {
    vi.useFakeTimers()
    const { socket, client, drained } = await readyClient({ reconnectBaseMs: 10 })
    client.stop()
    socket.emit('close', 1006, Buffer.from('abnormal'))
    expect(drained).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(socket.types()).not.toContain('stop')
    expect(socket.listenerCount('message')).toBe(1)
    client.stop()
    expect(drained).toHaveLength(1)
  })

  it('ready前のstopは従来どおり即座に閉じる', async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    const drained: unknown[] = []
    const client = new RelayClient({
      session: { ...session }, accessToken: vi.fn(async () => 'access-token'),
      socketFactory: () => socket, onEvent: vi.fn(), onUnavailable: vi.fn(),
      onStopDrained: (summary) => drained.push(summary)
    })
    const starting = client.start()
    await vi.waitFor(() => expect(socket.listenerCount('message')).toBe(1))
    socket.emit('open')
    client.stop()
    await expect(starting).rejects.toThrow('stopped')
    expect(socket.closes).toEqual([{ code: 1000, reason: 'normal' }])
    expect(drained).toEqual([])
  })
})

describe('S67-1 / S67-2 境界監査2026-09-12: serverのbackpressure通知とsession作成の利用者操作待ち', () => {
  const degradedEvent = (reason: string, seq = 1) => ({ type: 'degraded', seq, session_generation: 1, reason })

  it('degraded(backpressure)は接続を自壊させず、recoveredで同一generationのまま再入場する', async () => {
    const fixture = coordinatorFixture(async () => relaySession(1))
    await fixture.coordinator.startMeeting('meeting-backpressure', relayAttempt('zh-Hans'))
    expect(fixture.readyEpochs).toEqual([1])

    fixture.clients[0]!.emit(degradedEvent('backpressure', 1))
    expect(fixture.clients[0]!.stopped).toBe(false)
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'backpressure' })
    expect(fixture.starts).toHaveLength(1)

    fixture.clients[0]!.emit(degradedEvent('recovered', 2))
    await vi.waitFor(() => expect(fixture.readyEpochs).toEqual([1, 1]))
    expect(fixture.availability.at(-1)).toEqual({ available: true, reason: null })
    expect(fixture.starts).toHaveLength(1)
  })

  it('session作成のconsent_requiredは同意待ちとして縮退し、session再作成timerを起こさない', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => { throw new Error('consent_required') })
    await fixture.coordinator.startMeeting('meeting-consent', relayAttempt('ko'))
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'consent_required' })
    expect(fixture.failedEpochs).toEqual([{ activeEpoch: 1, retryable: false }])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(fixture.starts).toHaveLength(1)
    expect(boostDegradedReasonForRelay('consent_required')).toBe('consent_required')
    expect(decideRelaySessionRetry('consent_required')).toBe('stop')
  })

  it('session作成のnot_entitledはcontact_supportではなく購入待ち(quota cadence)へ畳む', async () => {
    vi.useFakeTimers()
    const fixture = coordinatorFixture(async () => { throw new Error('not_entitled') })
    await fixture.coordinator.startMeeting('meeting-plan', relayAttempt('zh-Hans'))
    expect(fixture.availability.at(-1)).toEqual({ available: false, reason: 'quota_exhausted' })
    expect(boostDegradedReasonForRelay('quota_exhausted')).toBe('quota_exhausted')
  })
})

describe('S67-5 relay ws_urlはAPI originまたは設定allowlist内のHTTPS originだけを許す', () => {
  it('allowlistが空なら同一originのみ、allowlistに載せた別originはBearer付与を許す', () => {
    expect(validateRelayWsUrl('wss://api.example.invalid/ws/relay', 'https://api.example.invalid')).toBe(true)
    expect(validateRelayWsUrl('wss://relay.example.invalid/ws/relay', 'https://api.example.invalid')).toBe(false)
    expect(validateRelayWsUrl('wss://relay.example.invalid/ws/relay', 'https://api.example.invalid', ['https://relay.example.invalid'])).toBe(true)
    expect(validateRelayWsUrl('ws://relay.example.invalid/ws/relay', 'https://api.example.invalid', ['https://relay.example.invalid'])).toBe(false)
    expect(validateRelayWsUrl('wss://other.example.invalid/ws/relay', 'https://api.example.invalid', ['https://relay.example.invalid'])).toBe(false)
  })
})
