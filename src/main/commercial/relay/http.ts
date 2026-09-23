import { randomUUID } from 'node:crypto'
import {
  buildStartSessionRequest,
  decodeRelaySessionReference,
  decodeRelayStartedSessionReference,
  type RelaySessionReference,
  type RelayStartedSessionReference,
  type StartSessionInput
} from './protocol'

export interface RelaySessionApiOptions {
  apiUrl: string
  dedicated?: boolean
  accessToken(forceRefresh: boolean): Promise<string | null>
  cleanupAccessToken?(): Promise<string | null> | string | null
  fetch?: typeof fetch
  idempotencyKey?: () => string
  allowedWsOrigins?: readonly string[]
  requestDeadlineMs?: number
}

export class RelayHttpError extends Error {
  constructor(readonly code: string, readonly responseLost = false, readonly status?: number) {
    super(code)
  }
}

/** OpenAPI session lifecycle client。tokenはheaderだけに置き、rendererへ公開しない。 */
export class RelaySessionApi {
  private readonly fetcher: typeof fetch
  private readonly newKey: () => string
  private readonly activeRequests = new Map<AbortController, (error: Error) => void>()

  constructor(private readonly options: RelaySessionApiOptions) {
    this.fetcher = options.fetch ?? fetch
    this.newKey = options.idempotencyKey ?? randomUUID
  }

  async start(input: StartSessionInput): Promise<RelayStartedSessionReference> {
    const request = buildStartSessionRequest(input)
    const key = this.newKey()
    try {
      return await this.postSession(request, key)
    } catch (error) {
      // A lost response may have committed a billable operation. Replay its exact key/body.
      // Explicit stop/logout cancellation is never retried.
      if (error instanceof RelayHttpError && !error.responseLost) throw error
      return this.postSession(request, key)
    }
  }

  async active(): Promise<RelaySessionReference | null> {
    const value = await this.request<unknown>('/api/sessions/active')
    return value === null ? null : this.decodeSession(value)
  }

  async activeForCleanup(): Promise<RelaySessionReference | null> {
    const value = await this.request<unknown>('/api/sessions/active', {}, false, true)
    return value === null ? null : this.decodeSession(value)
  }

  async end(sessionId: string): Promise<void> {
    try {
      await this.request<void>(
        `/api/sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
        false,
        true
      )
    } catch (error) {
      // Dedicated relay removes ended sessions before the client's strict cleanup DELETE.
      if (!this.options.dedicated || !(error instanceof RelayHttpError) || error.code !== 'session_not_found' || error.status !== 404) throw error
    }
  }

  /** Stop/logout uses this before waiting for session replacement. */
  abortAll(): void {
    for (const [controller, reject] of this.activeRequests) {
      controller.abort()
      reject(new RelayHttpError('connection_failed'))
    }
    this.activeRequests.clear()
  }

  private async postSession(
    body: ReturnType<typeof buildStartSessionRequest>,
    idempotencyKey: string
  ): Promise<RelayStartedSessionReference> {
    const value = await this.request<unknown>('/api/sessions', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body)
    })
    try {
      const session = decodeRelayStartedSessionReference(value, this.options.apiUrl, this.options.allowedWsOrigins, this.options.dedicated)
      if (session.runway.billingProfile === 'dedicated_input_audio_v1' && session.runway.billingSource !== body.billing_source) {
        throw new Error('protocol_error')
      }
      return session
    } catch {
      throw new RelayHttpError('protocol_error')
    }
  }

  private decodeSession(value: unknown): RelaySessionReference {
    try {
      return decodeRelaySessionReference(value, this.options.apiUrl, this.options.allowedWsOrigins)
    } catch {
      throw new RelayHttpError('protocol_error')
    }
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    refreshed = false,
    cleanup = false
  ): Promise<T> {
    const controller = new AbortController()
    let rejectAbort: (error: Error) => void = () => undefined
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    this.activeRequests.set(controller, rejectAbort)
    const deadlineMs = this.options.requestDeadlineMs ?? 8_000
    let rejectDeadline: (error: Error) => void = () => undefined
    const timedOut = new Promise<never>((_resolve, reject) => { rejectDeadline = reject })
    const timer = setTimeout(() => {
      controller.abort()
      rejectDeadline(new RelayHttpError('connection_failed', true))
    }, deadlineMs)
    timer.unref?.()
    try {
      return await Promise.race([(async () => {
        const token = cleanup && this.options.cleanupAccessToken
          ? await this.options.cleanupAccessToken()
          : await this.options.accessToken(refreshed)
        if (controller.signal.aborted) throw new RelayHttpError('connection_failed')
        if (!token) throw new RelayHttpError('stale_token')
        const headers = new Headers(init.headers)
        headers.set('Authorization', `Bearer ${token}`)
        if (init.body !== undefined) headers.set('Content-Type', 'application/json')
        const response = await this.fetcher(`${this.options.apiUrl}${path}`, {
          ...init, headers, signal: controller.signal, redirect: 'error'
        })
        if (response.ok) {
          if (response.status === 204) return undefined as T
          // Body truncation is also response loss; keep the same operation identity.
          return await response.json() as T
        }
        const body = (await response.json().catch(() => ({}))) as { code?: unknown }
        const code = typeof body.code === 'string' ? body.code : 'server_unavailable'
        if (!cleanup && response.status === 401 && code === 'stale_token' && !refreshed) {
          if (controller.signal.aborted) throw new RelayHttpError('connection_failed')
          return this.request<T>(path, init, true)
        }
        throw new RelayHttpError(code, false, response.status)
      })(), timedOut, aborted])
    } finally {
      clearTimeout(timer)
      this.activeRequests.delete(controller)
    }
  }
}
