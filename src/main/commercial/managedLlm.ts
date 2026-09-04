import OpenAI from 'openai'
import { createHash } from 'node:crypto'
import { config } from '../config'
import {
  invalidateLlmLanes,
  type Llm,
  type LlmLane,
  type ManagedCloudLlmProvider
} from '../pipeline/llm'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { CommercialController } from './auth'

const MANAGED_MINUTES_LANES = ['live-minutes', 'minutes', 'distill'] as const satisfies readonly LlmLane[]
const MANAGED_MINUTES_LANE_SET = new Set<LlmLane>(MANAGED_MINUTES_LANES)
const CAPABILITY_TIMEOUT_MS = 8_000
const COMPLETION_TIMEOUT_MS = 30_000

// Resolve lazily: config and the edition bridge share a production bundle and
// a top-level read here creates a CJS initialization cycle in actual Electron.
// Pricing policy currently approves Terra as the single normal-path model.
const commercialMinutesModel = (): string => config.listen.translator.model

export interface ManagedLlmEffectLease {
  isCurrent(): boolean
  idempotencyScope(): {
    readonly accountEpoch: number
    readonly meetingGeneration: number
    readonly meetingId: string
    readonly intentId: string
    readonly relayEpoch: number
  }
}

export type ManagedLlmFailureReason =
  | 'minutes_unavailable'
  | 'quota_exhausted'
  | 'account_blocked'
  | 'provider_unavailable'

export interface CommercialManagedLlmDependencies {
  controller: CommercialController
  runtimeConfig(): { readonly apiUrl: string } | null
  currentCloudAttempt(): RelayCloudAttemptEpoch | null
  captureEffect(): ManagedLlmEffectLease | null
  onUnavailable(reason: ManagedLlmFailureReason): void
  preview?: boolean
}

interface CapabilityResponse {
  readonly available: true
  readonly model: string
}

function validCapability(value: unknown, model: string): value is CapabilityResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return record.available === true && record.model === model
}

function previewCompletion(): Response {
  return new Response(JSON.stringify({
    id: 'chatcmpl-commercial-preview',
    object: 'chat.completion',
    created: 0,
    model: commercialMinutesModel(),
    choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** Commercial-only, non-streaming metered minutes provider. */
export class CommercialManagedLlmProvider implements ManagedCloudLlmProvider {
  private readyKey: string | null = null
  private suspendedKey: string | null = null
  private availabilityRevision = 0
  private readonly clients = new Map<string, Llm>()

  constructor(private readonly dependencies: CommercialManagedLlmDependencies) {}

  owns(lane: LlmLane): boolean {
    return MANAGED_MINUTES_LANE_SET.has(lane)
  }

  retryAvailability(): void {
    this.availabilityRevision += 1
    this.readyKey = null
    this.suspendedKey = null
    this.clients.clear()
    invalidateLlmLanes(MANAGED_MINUTES_LANES)
  }

  async resolve(lane: LlmLane): Promise<Llm | null> {
    if (!this.owns(lane)) return null
    const runtime = this.dependencies.runtimeConfig()
    const attempt = this.dependencies.currentCloudAttempt()
    if (!runtime || !attempt) return null
    const key = `${this.dependencies.controller.authorityGeneration()}:${attempt.activeEpoch}:${runtime.apiUrl}`
    const availabilityRevision = this.availabilityRevision
    if (this.suspendedKey === key) return null
    if (this.readyKey !== key) {
      const available = await this.preflight(runtime)
      // Capability I/O is only evidence for the exact authority/relay/retry
      // generation that requested it. A late proof must never mint a client
      // for a newer cloud-effect lease.
      if (!this.providerIdentityCurrent(key, availabilityRevision)) return null
      if (!available) {
        this.suspendedKey = key
        return null
      }
      this.readyKey = key
    }
    if (!this.providerIdentityCurrent(key, availabilityRevision) || this.readyKey !== key) return null
    const clientKey = `${key}:${lane}`
    const cached = this.clients.get(clientKey)
    if (cached) return cached
    const client = this.createClient(runtime, key, lane, availabilityRevision)
    this.clients.set(clientKey, client)
    return client
  }

  private async preflight(runtime: { readonly apiUrl: string }): Promise<boolean> {
    if (this.dependencies.preview) return true
    try {
      for (const model of [commercialMinutesModel()]) {
        const response = await this.dependencies.controller.meteredLlmFetch(
          `${runtime.apiUrl}/llm/v1/capabilities`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model }),
            signal: AbortSignal.timeout(CAPABILITY_TIMEOUT_MS)
          }
        )
        if (!response.ok || !validCapability(await response.json().catch(() => null), model)) {
          return false
        }
      }
      return true
    } catch {
      return false
    }
  }

  private createClient(
    runtime: { readonly apiUrl: string },
    key: string,
    lane: LlmLane,
    availabilityRevision: number
  ): Llm {
    const meteredFetch: typeof fetch = async (input, init) => {
      if (!this.providerLeaseCurrent(key, availabilityRevision)) {
        throw new Error('commercial_llm_effect_provider_revoked')
      }
      const lease = this.dependencies.captureEffect()
      if (!lease?.isCurrent()) throw new Error('commercial_llm_effect_not_authorized')
      const requestBody = typeof init?.body === 'string' ? init.body : ''
      if (!requestBody) throw new Error('commercial_llm_effect_invalid_request_body')
      const scope = lease.idempotencyScope()
      const requestHash = createHash('sha256').update(requestBody).digest('hex')
      const idempotencyKey = `jido-llm-${createHash('sha256').update(JSON.stringify([
        scope.accountEpoch,
        scope.meetingGeneration,
        scope.meetingId,
        scope.intentId,
        scope.relayEpoch,
        lane,
        requestHash
      ])).digest('hex')}`
      const headers = new Headers(init?.headers)
      headers.set('Idempotency-Key', idempotencyKey)
      try {
        const response = this.dependencies.preview
          ? previewCompletion()
          : await this.dependencies.controller.meteredLlmFetch(
              input,
              { ...init, headers },
              false
            )
        if (!lease.isCurrent()) throw new Error('commercial_llm_effect_superseded')
        if (!response.ok) {
          const reason = await managedFailureReason(response)
          this.suspend(key, reason)
          return response
        }
        if (!this.providerLeaseCurrent(key, availabilityRevision)) {
          throw new Error('commercial_llm_effect_provider_revoked')
        }
        return response
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('commercial_llm_effect_')) throw error
        this.suspend(key, 'minutes_unavailable')
        throw error
      }
    }
    return {
      client: new OpenAI({
        apiKey: 'commercial-native-authority',
        baseURL: `${runtime.apiUrl}/llm/v1`,
        fetch: meteredFetch,
        timeout: COMPLETION_TIMEOUT_MS,
        maxRetries: 0
      }),
      fastModel: commercialMinutesModel(),
      qualityModel: commercialMinutesModel(),
      label: 'Boost Cloud',
      local: false,
      provider: 'commercial-metered'
    }
  }

  private providerLeaseCurrent(key: string, revision: number): boolean {
    return this.providerIdentityCurrent(key, revision) &&
      this.readyKey === key && this.suspendedKey !== key
  }

  private providerIdentityCurrent(key: string, revision: number): boolean {
    const runtime = this.dependencies.runtimeConfig()
    const attempt = this.dependencies.currentCloudAttempt()
    if (!runtime || !attempt) return false
    return revision === this.availabilityRevision &&
      key === `${this.dependencies.controller.authorityGeneration()}:${attempt.activeEpoch}:${runtime.apiUrl}`
  }

  private suspend(key: string, reason: ManagedLlmFailureReason): void {
    if (this.suspendedKey === key) return
    // Revoke every closure issued under this proof before publishing the
    // failure. A caller that retained the old OpenAI client cannot send a
    // second billable request while provider replacement is still pending.
    this.availabilityRevision += 1
    this.suspendedKey = key
    this.readyKey = null
    this.clients.clear()
    invalidateLlmLanes(MANAGED_MINUTES_LANES)
    this.dependencies.onUnavailable(reason)
  }
}

async function managedFailureReason(response: Response): Promise<ManagedLlmFailureReason> {
  const body = await response.clone().json().catch(() => null) as {
    error?: { code?: unknown }
  } | null
  const code = body?.error?.code
  if (response.status === 402 || code === 'insufficient_balance' || code === 'quota_exhausted') {
    return 'quota_exhausted'
  }
  if (response.status === 403 || code === 'account_frozen') return 'account_blocked'
  if (response.status === 400 && code === 'invalid_request_error') return 'provider_unavailable'
  return 'minutes_unavailable'
}
