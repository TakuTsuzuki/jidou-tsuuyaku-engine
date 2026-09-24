import { describe, expect, it, vi } from 'vitest'
import { CommercialManagedLlmProvider } from '../src/main/commercial/managedLlm'
import { catalogFixture } from './fixtures/languageCatalog'
import type { CommercialController } from '../src/main/commercial/auth'

function fixture(options: {
  authorized?: boolean
  usageTokenOk?: boolean
  completionStatus?: number
  completionCode?: string
  usageTokenGate?: Promise<void>
} = {}) {
  let attemptEpoch = 9
  const acquireLlmUsageToken = vi.fn(async () => {
    await options.usageTokenGate
    return options.usageTokenOk === false
      ? { ok: false as const, code: 'not_entitled' as const }
      : { ok: true as const, token: 'cgt_test' }
  })
  const meteredLlmFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    const status = options.completionStatus ?? 200
    return new Response(JSON.stringify(status >= 400 ? {
      error: {
        message: 'provider unavailable',
        type: 'server_error',
        code: options.completionCode ?? 'provider_error'
      }
    } : {
      id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'gpt-5.6-terra',
      choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    }), { status, headers: { 'content-type': 'application/json' } })
  })
  const controller = {
    authorityGeneration: () => 4,
    acquireLlmUsageToken,
    meteredLlmFetch
  } as unknown as CommercialController
  const unavailable = vi.fn()
  const provider = new CommercialManagedLlmProvider({
    controller,
    runtimeConfig: () => ({ apiUrl: 'https://api.example.invalid' }),
    currentCloudAttempt: () => ({
      application: 'cloud', path: 'relay', activeEpoch: attemptEpoch,
      catalog: catalogFixture.identity, directionalCapabilityIds: ['ja:en:listen:relay', 'en:ja:listen:relay'],
      pair: { myLanguage: 'ja', meetingLanguage: 'en' }, mode: 'listen'
    }),
    captureEffect: () => ({
      isCurrent: () => options.authorized !== false,
      idempotencyScope: () => ({
        accountEpoch: 4,
        meetingGeneration: 3,
        meetingId: 'meeting-managed-llm',
        intentId: 'intent-managed-llm',
        relayEpoch: attemptEpoch
      })
    }),
    onUnavailable: unavailable
  })
  return {
    provider,
    acquireLlmUsageToken,
    meteredLlmFetch,
    unavailable,
    setAttemptEpoch: (value: number) => { attemptEpoch = value }
  }
}

describe('Commercial metered minutes LLM (S39-10 / S67-3)', () => {
  it('owns only non-streaming minutes lanes; readiness is usage-token issuance and never touches the LLM entry', async () => {
    const { provider, acquireLlmUsageToken, meteredLlmFetch } = fixture()

    expect(provider.owns('subtitle')).toBe(false)
    expect(provider.owns('speak')).toBe(false)
    expect(provider.owns('live')).toBe(false)
    expect(provider.owns('live-minutes')).toBe(true)
    expect(provider.owns('minutes')).toBe(true)
    expect(provider.owns('distill')).toBe(true)

    const llm = await provider.resolve('live-minutes')
    expect(llm).toMatchObject({ local: false, provider: 'commercial-metered' })
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(1)
    expect(meteredLlmFetch).not.toHaveBeenCalled()
  })

  it('sends an authorized completion only to the non-streaming metered endpoint', async () => {
    const { provider, meteredLlmFetch, unavailable } = fixture()
    const llm = await provider.resolve('minutes')
    const completion = await llm!.client.chat.completions.create({
      model: llm!.qualityModel,
      messages: [{ role: 'user', content: 'new transcript only' }],
      max_completion_tokens: 32
    })

    expect(completion.choices[0]?.message.content).toBe('{}')
    expect(llm).toMatchObject({
      fastModel: 'gpt-5.6-terra',
      qualityModel: 'gpt-5.6-terra',
      provider: 'commercial-metered'
    })
    expect(meteredLlmFetch).toHaveBeenCalledTimes(1)
    const [input, init] = meteredLlmFetch.mock.calls[0]!
    expect(String(input)).toBe('https://api.example.invalid/llm/v1/chat/completions')
    const requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(requestBody).toMatchObject({ model: 'gpt-5.6-terra' })
    expect(requestBody.stream).not.toBe(true)
    expect(new Headers(init?.headers).get('Idempotency-Key')).toMatch(/^jido-llm-[a-f0-9]{64}$/u)
    expect(unavailable).not.toHaveBeenCalled()
  })

  it('derives stable per-scope/lane/body idempotency keys', async () => {
    const { provider, meteredLlmFetch } = fixture()
    const minutes = await provider.resolve('minutes')
    const live = await provider.resolve('live-minutes')
    const request = (llm: NonNullable<typeof minutes>, content: string) =>
      llm.client.chat.completions.create({
        model: llm.qualityModel,
        messages: [{ role: 'user', content }],
        max_completion_tokens: 32
      })
    await request(minutes!, 'same body')
    await request(minutes!, 'same body')
    await request(minutes!, 'different body')
    await request(live!, 'same body')

    const keys = meteredLlmFetch.mock.calls.map(([, init]) =>
      new Headers(init?.headers).get('Idempotency-Key'))
    expect(keys[0]).toBe(keys[1])
    expect(keys[2]).not.toBe(keys[0])
    expect(keys[3]).not.toBe(keys[0])
  })

  it('separates the same request body across relay effect epochs', async () => {
    const { provider, meteredLlmFetch, setAttemptEpoch } = fixture()
    const first = await provider.resolve('minutes')
    const request = (llm: NonNullable<typeof first>) => llm.client.chat.completions.create({
      model: llm.qualityModel,
      messages: [{ role: 'user', content: 'same body in a different relay epoch' }],
      max_completion_tokens: 32
    })
    await request(first!)
    setAttemptEpoch(10)
    provider.retryAvailability()
    const second = await provider.resolve('minutes')
    await request(second!)

    const completionCalls = meteredLlmFetch.mock.calls.filter(([input]) =>
      String(input).endsWith('/chat/completions'))
    expect(completionCalls).toHaveLength(2)
    const keys = completionCalls.map(([, init]) =>
      new Headers(init?.headers).get('Idempotency-Key'))
    expect(keys[1]).not.toBe(keys[0])
  })

  it('does not commit a late usage-token proof across a relay epoch change', async () => {
    let releaseToken!: () => void
    const usageTokenGate = new Promise<void>((resolve) => { releaseToken = resolve })
    const { provider, acquireLlmUsageToken, setAttemptEpoch } = fixture({ usageTokenGate })
    const stale = provider.resolve('minutes')
    await vi.waitFor(() => expect(acquireLlmUsageToken).toHaveBeenCalledTimes(1))

    setAttemptEpoch(10)
    provider.retryAvailability()
    releaseToken()

    await expect(stale).resolves.toBeNull()
    await expect(provider.resolve('minutes')).resolves.not.toBeNull()
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(2)
  })

  it('requires a current processing/relay lease for every billable request', async () => {
    const { provider, meteredLlmFetch } = fixture({ authorized: false })
    const llm = await provider.resolve('live-minutes')
    expect(llm).not.toBeNull()
    await expect(llm!.client.chat.completions.create({
      model: llm!.fastModel,
      messages: [{ role: 'user', content: 'never-send' }],
      max_completion_tokens: 32
    })).rejects.toThrow('Connection error')
    expect(meteredLlmFetch).not.toHaveBeenCalled()
  })

  it('suspends the current relay epoch after one failed billable request without retrying', async () => {
    const { provider, meteredLlmFetch, unavailable } = fixture({ completionStatus: 503 })
    const llm = await provider.resolve('live-minutes')
    await expect(llm!.client.chat.completions.create({
      model: llm!.fastModel,
      messages: [{ role: 'user', content: 'new transcript only' }],
      max_completion_tokens: 32
    })).rejects.toThrow()

    expect(meteredLlmFetch).toHaveBeenCalledTimes(1)
    expect(unavailable).toHaveBeenCalledTimes(1)
    expect(unavailable).toHaveBeenCalledWith('minutes_unavailable')
    await expect(provider.resolve('minutes')).resolves.toBeNull()
    expect(meteredLlmFetch).toHaveBeenCalledTimes(1)

    await expect(llm!.client.chat.completions.create({
      model: llm!.fastModel,
      messages: [{ role: 'user', content: 'must-not-send-from-revoked-client' }],
      max_completion_tokens: 32
    })).rejects.toThrow('Connection error')
    expect(meteredLlmFetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    [402, 'insufficient_balance', 'quota_exhausted'],
    [402, 'supplier_paused', 'provider_unavailable'],
    [403, 'account_frozen', 'account_blocked'],
    [400, 'invalid_request_error', 'provider_unavailable'],
    [429, 'rate_limited', 'minutes_unavailable'],
    [502, 'upstream_error', 'minutes_unavailable']
  ] as const)('maps HTTP %s/%s to %s without an SDK retry', async (status, code, reason) => {
    const { provider, meteredLlmFetch, unavailable } = fixture({
      completionStatus: status,
      completionCode: code
    })
    const llm = await provider.resolve('minutes')
    await expect(llm!.client.chat.completions.create({
      model: llm!.qualityModel,
      messages: [{ role: 'user', content: 'new transcript only' }],
      max_completion_tokens: 32
    })).rejects.toThrow()

    expect(unavailable).toHaveBeenCalledExactlyOnceWith(reason)
    expect(meteredLlmFetch).toHaveBeenCalledTimes(1)
  })

  it('usage-token refusal is a local fallback gate, never a direct-provider escape (S67-3)', async () => {
    const { provider, acquireLlmUsageToken, meteredLlmFetch } = fixture({ usageTokenOk: false })
    await expect(provider.resolve('live-minutes')).resolves.toBeNull()
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(1)
    expect(meteredLlmFetch).not.toHaveBeenCalled()
    // Suspended for this authority/relay generation: no second issuance attempt until retryAvailability.
    await expect(provider.resolve('minutes')).resolves.toBeNull()
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(1)
  })

  it('can force a fresh server proof for the next admission even at the same relay epoch', async () => {
    const { provider, acquireLlmUsageToken } = fixture()
    await expect(provider.resolve('minutes')).resolves.not.toBeNull()
    await expect(provider.resolve('live-minutes')).resolves.not.toBeNull()
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(1)

    provider.retryAvailability()
    await expect(provider.resolve('minutes')).resolves.not.toBeNull()
    expect(acquireLlmUsageToken).toHaveBeenCalledTimes(2)
  })
})
