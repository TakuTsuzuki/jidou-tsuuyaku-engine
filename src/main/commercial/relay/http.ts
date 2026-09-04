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
  accessToken(forceRefresh: boolean): Promise<string | null>
  cleanupAccessToken?(): Promise<string | null> | string | null
  fetch?: typeof fetch
  idempotencyKey?: () => string
  allowedWsOrigins?: readonly string[]
  requestDeadlineMs?: number
}

export class RelayHttpError extends Error {
  constructor(readonly code: string) {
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
      // 明示的なHTTP errorはserverが応答済み。active回復が必要なのは応答喪失だけ。
      if (error instanceof RelayHttpError) throw error
      const active = await this.active()
      if (active?.meeting_id === input.meetingId) {
        // 201固有のrunway値を失ったため契約どおり回復sessionを終了し、新sessionを作る。
        await this.end(active.session_id)
        return this.postSession(request, this.newKey())
      }
      // serverにactiveが無ければ、同じ冪等keyで元の試行を安全に再送する。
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
    await this.request<void>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
      false,
      true
    )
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
      return decodeRelayStartedSessionReference(value, this.options.apiUrl, this.options.allowedWsOrigins)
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
      rejectDeadline(new RelayHttpError('connection_failed'))
    }, deadlineMs)
    timer.unref?.()
    let response: Response
    try {
      response = await Promise.race([(async () => {
        const token = cleanup && this.options.cleanupAccessToken
          ? await this.options.cleanupAccessToken()
          : await this.options.accessToken(refreshed)
        if (!token) throw new RelayHttpError('stale_token')
        const headers = new Headers(init.headers)
        headers.set('Authorization', `Bearer ${token}`)
        if (init.body !== undefined) headers.set('Content-Type', 'application/json')
        return this.fetcher(`${this.options.apiUrl}${path}`, { ...init, headers, signal: controller.signal })
      })(), timedOut, aborted])
    } finally {
      clearTimeout(timer)
      this.activeRequests.delete(controller)
    }
    if (response.ok) {
      if (response.status === 204) return undefined as T
      try {
        return (await response.json()) as T
      } catch {
        throw new RelayHttpError('protocol_error')
      }
    }
    const body = (await response.json().catch(() => ({}))) as { code?: unknown }
    const code = typeof body.code === 'string' ? body.code : 'server_unavailable'
    if (!cleanup && response.status === 401 && code === 'stale_token' && !refreshed) {
      return this.request<T>(path, init, true)
    }
    throw new RelayHttpError(code)
  }
}
