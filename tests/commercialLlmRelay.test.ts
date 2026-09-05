import { describe, expect, it, vi } from 'vitest'
import { CommercialLlmRelayClient, CommercialLlmRelayError } from '../src/main/commercial/llmRelay'
import type { CommercialRuntimeConfig } from '../src/main/commercial/config'

const runtime: CommercialRuntimeConfig = {
  releaseTargetId: 'commercial-100',
  dependencyReleaseTargetId: 'commercial-live-initial',
  contractId: 'Commercial100',
  environmentAuthorityPointer: 'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100',
  apiUrl: 'https://api.example',
  supabaseUrl: 'https://auth.example',
  supabaseAnonKey: 'publishable',
  environment: 'live',
  credentialIssuerId: 'issuer',
  accountRef: 'account',
  credentialMetadataSha256: 'a'.repeat(64),
  endpointMetadataSha256: 'b'.repeat(64)
}

const completion = {
  id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: 'gpt-5.6-terra',
  choices: [{ index: 0, message: { role: 'assistant', content: '{"facts":[]}' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
}

describe('Commercial metered LLM relay client', () => {
  it('posts only to the fixed /llm/v1 origin with the native JWT', async () => {
    const accessToken = vi.fn(async () => 'jwt-one')
    const relayFetch = vi.fn(async () => new Response(JSON.stringify(completion), {
      status: 200, headers: { 'content-type': 'application/json' }
    }))
    const client = new CommercialLlmRelayClient(
      { relayAccessToken: accessToken }, () => runtime, relayFetch
    ).asOpenAi()

    const result = await client.chat.completions.create({
      model: 'gpt-5.6-terra', messages: [{ role: 'user', content: 'minutes' }],
      max_completion_tokens: 100
    })

    expect(result).toEqual(completion)
    const [url, init] = relayFetch.mock.calls[0] ?? []
    expect(String(url)).toBe('https://api.example/llm/v1/chat/completions')
    expect(init?.headers).toEqual(expect.objectContaining({ authorization: 'Bearer jwt-one' }))
    expect(JSON.parse(String(init?.body))).toEqual(expect.objectContaining({
      model: 'gpt-5.6-terra', max_completion_tokens: 100
    }))
    expect(accessToken).toHaveBeenCalledWith(false)
  })

  it('refreshes once on 401 and never exposes an internal machine credential', async () => {
    const accessToken = vi.fn(async (refresh: boolean) => refresh ? 'jwt-two' : 'jwt-one')
    const relayFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'invalid_api_key' } }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(completion), { status: 200 }))
    const client = new CommercialLlmRelayClient(
      { relayAccessToken: accessToken }, () => runtime, relayFetch
    ).asOpenAi()

    await expect(client.chat.completions.create({
      model: 'gpt-5.6-terra', messages: [{ role: 'user', content: 'minutes' }]
    })).resolves.toEqual(completion)
    expect(accessToken.mock.calls).toEqual([[false], [true]])
    expect(relayFetch.mock.calls[1]?.[1]?.headers).toEqual(expect.objectContaining({
      authorization: 'Bearer jwt-two'
    }))
  })

  it('fails closed when the commercial runtime authority is unavailable', async () => {
    const client = new CommercialLlmRelayClient(
      { relayAccessToken: vi.fn(async () => 'jwt') }, () => null, vi.fn()
    ).asOpenAi()
    await expect(client.chat.completions.create({
      model: 'gpt-5.6-terra', messages: [{ role: 'user', content: 'minutes' }]
    })).rejects.toEqual(expect.objectContaining<Partial<CommercialLlmRelayError>>({
      status: 503, code: 'relay_unconfigured'
    }))
  })
})
