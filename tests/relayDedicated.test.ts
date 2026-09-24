import { fakeCommercialRuntimeConfig } from './helpers/commercialRuntimeConfig'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildStartSessionRequest, decodeRelayStartedSessionReference, type StartSessionInput } from '../src/main/commercial/relay/protocol'
import { RelaySessionApi } from '../src/main/commercial/relay/http'
import { CommercialRelayCoordinator } from '../src/main/commercial/relay/coordinator'
import type { RelayClientOptions } from '../src/main/commercial/relay/client'
import type { CommercialController } from '../src/main/commercial/auth'
import { origin, dedicatedResponse, attempt } from './helpers/relayDedicatedFixture'

const input = (): StartSessionInput => ({ meetingId: 'meeting-u3b', cloudAttempt: attempt() })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
describe('S39-U3b dedicated relay', () => {
  it('serializes only selected source, defaults monthly and rejects invalid input', () => {
    expect(buildStartSessionRequest(input()).billing_source).toBe('monthly')
    expect(buildStartSessionRequest({ ...input(), billingSource: 'prepaid' }).billing_source).toBe('prepaid')
    for (const source of ['auto', null, 1, [], {}]) expect(() => buildStartSessionRequest({ ...input(), billingSource: source as never })).toThrow()
    expect(Object.keys(buildStartSessionRequest(input())).sort()).toEqual(['billing_source', 'capability', 'meeting_id', 'meeting_language', 'mode', 'my_language', 'protocol_version'])
  })
  it('decodes native runway without fabricating legacy holds or warnings', () => {
    const session = decodeRelayStartedSessionReference(dedicatedResponse(), origin, [], true)
    expect(session.runway).toEqual({ billingProfile: 'dedicated_input_audio_v1', billingSource: 'monthly', rateVersion: 'audio-v1', meterUnit: 'audio_ms', inputWindowSeconds: 30, refillAtRemainingSeconds: 25, maxTransferRealtimeMultiplier: 4 })
    expect(Object.isFrozen(session.runway)).toBe(true)
  })
  it('rejects every missing/mistyped native field and mismatched WS origin', () => {
    for (const key of ['billing_profile', 'billing_source', 'rate_version', 'meter_unit', 'runway']) {
      for (const invalid of [undefined, null, 1, [], {}]) expect(() => decodeRelayStartedSessionReference({ ...dedicatedResponse(), [key]: invalid }, origin, [], true)).toThrow()
    }
    for (const key of Object.keys(dedicatedResponse().runway)) {
      for (const invalid of [undefined, null, '30', -1, Infinity, 0]) expect(() => decodeRelayStartedSessionReference({ ...dedicatedResponse(), runway: { ...dedicatedResponse().runway, [key]: invalid } }, origin, [], true)).toThrow()
    }
    expect(() => decodeRelayStartedSessionReference({ ...dedicatedResponse(), ws_url: 'wss://dedicated.example.evil/ws/relay' }, origin, [], true)).toThrow()
    expect(() => decodeRelayStartedSessionReference({ ...dedicatedResponse(), runway: { ...dedicatedResponse().runway, refill_at_remaining_seconds: 30 } }, origin, [], true)).toThrow()
  })
  it.each(['fetch', 'body', 'timeout', 'body-timeout'])('lost %s response retries the same POST/key without GET or DELETE', async lost => {
    const fetcher = vi.fn<typeof fetch>()
    if (lost === 'fetch') fetcher.mockRejectedValueOnce(Error('lost'))
    if (lost === 'body') fetcher.mockResolvedValueOnce(new Response('{'))
    if (lost === 'body-timeout') fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ start() {} })))
    if (lost === 'timeout') fetcher.mockImplementationOnce(() => new Promise(() => {}))
    fetcher.mockImplementation(async () => Response.json(dedicatedResponse()))
    const key = vi.fn(() => 'one-operation')
    const api = new RelaySessionApi({ apiUrl: origin, dedicated: true, accessToken: async () => 'test', fetch: fetcher, idempotencyKey: key, requestDeadlineMs: 10 })
    await expect(api.start(input())).resolves.toMatchObject({ session_id: dedicatedResponse().session_id })
    expect(key).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls).toHaveLength(2)
    for (const [url, init] of fetcher.mock.calls) {
      expect(url).toBe(origin + '/api/sessions'); expect(init?.method).toBe('POST')
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('one-operation')
      expect(init?.redirect).toBe('error')
    }
  })
  it('dedicated mode rejects legacy response and mismatched funding without retry', async () => {
    for (const value of [{ ...dedicatedResponse(), billing_profile: undefined }, dedicatedResponse('prepaid')]) {
      const fetcher = vi.fn(async () => Response.json(value))
      const api = new RelaySessionApi({ apiUrl: origin, dedicated: true, accessToken: async () => 'test', fetch: fetcher })
      await expect(api.start(input())).rejects.toThrow('protocol_error')
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  })
  it('dedicated DELETE accepts already-ended sessions but keeps auth/network errors visible', async () => {
    for (const code of ['session_not_found', 'stale_token', 'server_unavailable']) {
      const api = new RelaySessionApi({ apiUrl: origin, dedicated: true, accessToken: async () => 'test',
        fetch: async () => Response.json({ code }, { status: code === 'session_not_found' ? 404 : 403 }) })
      if (code === 'session_not_found') await expect(api.end(dedicatedResponse().session_id)).resolves.toBeUndefined()
      else await expect(api.end(dedicatedResponse().session_id)).rejects.toThrow(code)
    }
  })
  it('explicit cancellation never retries a lost request', async () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => {}))
    const api = new RelaySessionApi({ apiUrl: origin, dedicated: true, accessToken: async () => 'test', fetch: fetcher })
    const started = api.start(input()); const rejected = expect(started).rejects.toThrow('connection_failed')
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1)); api.abortAll(); await rejected
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each(['monthly_tokens_exhausted', 'monthly_uses_exhausted', 'prepaid_insufficient', 'no_active_subscription',
    'payment_issue', 'daily_audio_limit', 'billing_rate_mismatch', 'relay_disabled'])('HTTP %s becomes a bounded UI stop, never an automatic new operation', async code => {
    vi.useFakeTimers()
    const start = vi.fn(async () => { throw Error(code) }), events = vi.fn(), stopped = vi.fn()
    const coordinator = new CommercialRelayCoordinator({} as CommercialController, {
      runtimeConfig: () => fakeCommercialRuntimeConfig({ apiUrl: origin, relayUrl: origin, relayOrigins: [] }),
      createApi: () => ({ start, end: async () => {} }), createClient: vi.fn()
    })
    coordinator.setHooks({ onMessage() {}, onUiEvent: events, onAvailability() {}, onCloudLaneStopped: stopped })
    expect(await coordinator.startMeeting('meeting-u3b', attempt())).toBe(false)
    expect(events).toHaveBeenCalledWith({ type: 'quota_exhausted', reason: code, billingSource: 'monthly' })
    expect(stopped).toHaveBeenLastCalledWith('quota_exhausted', 'none')
    await vi.advanceTimersByTimeAsync(300000)
    expect(start).toHaveBeenCalledTimes(1)
    coordinator.dispose()
  })
  it('coordinator pins source, forwards stop reason and does not start another operation automatically', async () => {
    vi.useFakeTimers()
    const start = vi.fn(async (request: StartSessionInput) => decodeRelayStartedSessionReference(dedicatedResponse(request.billingSource), origin, [], true))
    const end = vi.fn(async () => {}), events = vi.fn(), stopped = vi.fn(), failed = vi.fn(), createApi = vi.fn((_options: ConstructorParameters<typeof RelaySessionApi>[0]) => ({ start, end }))
    let client!: RelayClientOptions
    const coordinator = new CommercialRelayCoordinator({ relayAccessToken: async () => 'test' } as unknown as CommercialController, {
      runtimeConfig: () => fakeCommercialRuntimeConfig({ apiUrl: 'https://old.example', relayUrl: origin, relayOrigins: [origin] }),
      createApi, createClient: options => { client = options; return { start: async () => options.onReady?.(), stop() {}, sendAudio() {}, flush() {} } }
    })
    coordinator.setHooks({ onMessage() {}, onUiEvent: events, onAvailability() {}, onCloudLaneStopped: stopped, onCloudAttemptReady: () => true, onCloudAttemptFailed: failed })
    await coordinator.startMeeting('meeting-u3b', attempt())
    expect(start.mock.calls[0][0].billingSource).toBe('monthly')
    expect(createApi.mock.calls[0][0]).toMatchObject({ apiUrl: origin, dedicated: true })
    client.onUnavailable('connection_failed')
    expect(failed).toHaveBeenLastCalledWith(1, 'connection_failed', true)
    client.onReady?.()
    await Promise.resolve()
    client.onEvent({ type: 'quota_warning', level: 10, remaining_seconds: 600 })
    expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'quota_warning' }))
    client.onEvent({ type: 'quota_exhausted', reason: 'monthly_uses_exhausted' })
    expect(events).toHaveBeenCalledWith({ type: 'quota_exhausted', reason: 'monthly_uses_exhausted', billingSource: 'monthly' })
    expect(stopped).toHaveBeenLastCalledWith('quota_exhausted', 'none')
    expect(failed).toHaveBeenLastCalledWith(1, 'quota_exhausted', false)
    await vi.advanceTimersByTimeAsync(300000)
    await coordinator.wakeQuotaRecovery(attempt())
    expect(start).toHaveBeenCalledTimes(1)
    await coordinator.stopMeeting()
    await coordinator.startMeeting('meeting-u3b', attempt(), { source: 'prepaid' })
    expect(start).toHaveBeenCalledTimes(2); expect(start.mock.calls[1][0].billingSource).toBe('prepaid')
    coordinator.dispose()
  })
})
