import type OpenAI from 'openai'
import type { CommercialController } from './auth'
import { commercialRuntimeConfig, type CommercialRuntimeConfig } from './config'

interface RelayErrorEnvelope {
  readonly error?: {
    readonly message?: unknown
    readonly code?: unknown
  }
}

export class CommercialLlmRelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'CommercialLlmRelayError'
  }
}

type CompletionRequest = Parameters<OpenAI['chat']['completions']['create']>[0]
type CompletionOptions = Parameters<OpenAI['chat']['completions']['create']>[1]
type CompletionResult = Awaited<ReturnType<OpenAI['chat']['completions']['create']>>

/**
 * Commercial-only OpenAI-compatible adapter. Authentication is the signed-in
 * native JWT; the server owns provider credentials and token metering.
 */
export class CommercialLlmRelayClient {
  constructor(
    private readonly auth: Pick<CommercialController, 'relayAccessToken'>,
    private readonly runtimeConfig: () => CommercialRuntimeConfig | null = commercialRuntimeConfig,
    private readonly fetchImplementation: typeof fetch = fetch
  ) {}

  configured(): boolean {
    return this.runtimeConfig() !== null
  }

  asOpenAi(): OpenAI {
    return {
      chat: {
        completions: {
          create: (request: CompletionRequest, options?: CompletionOptions) =>
            this.complete(request, options)
        }
      }
    } as unknown as OpenAI
  }

  private async complete(
    request: CompletionRequest,
    options?: CompletionOptions
  ): Promise<CompletionResult> {
    const config = this.runtimeConfig()
    if (!config) throw new CommercialLlmRelayError(503, 'relay_unconfigured', 'クラウド議事録が未設定です')
    const endpoint = new URL('/llm/v1/chat/completions', config.apiUrl)
    if (endpoint.origin !== config.apiUrl || endpoint.protocol !== 'https:') {
      throw new CommercialLlmRelayError(503, 'relay_origin_invalid', 'クラウド議事録の接続先が不正です')
    }
    const firstToken = await this.auth.relayAccessToken(false)
    if (!firstToken) throw new CommercialLlmRelayError(401, 'stale_token', 'ログインが必要です')

    const send = (token: string): Promise<Response> => this.fetchImplementation(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(request),
      signal: options?.signal ?? AbortSignal.timeout(options?.timeout ?? 120_000)
    })

    let response = await send(firstToken)
    if (response.status === 401) {
      const refreshed = await this.auth.relayAccessToken(true)
      if (!refreshed) throw new CommercialLlmRelayError(401, 'stale_token', 'ログインが必要です')
      response = await send(refreshed)
    }
    const body = await response.json().catch(() => null) as RelayErrorEnvelope | null
    if (!response.ok) {
      const code = typeof body?.error?.code === 'string' ? body.error.code : `relay_http_${response.status}`
      const message = typeof body?.error?.message === 'string'
        ? body.error.message
        : 'クラウド議事録の生成に失敗しました'
      throw new CommercialLlmRelayError(response.status, code, message)
    }
    return body as CompletionResult
  }
}
