import { randomUUID } from 'node:crypto'
import {
  buildStartSessionRequest,
  decodeRelaySessionReference,
  type RelaySessionReference,
  type StartSessionInput
} from './protocol'

export interface RelaySessionApiOptions {
  apiUrl: string
  accessToken(forceRefresh: boolean): Promise<string | null>
  fetch?: typeof fetch
  idempotencyKey?: () => string
  allowedWsOrigins?: readonly string[]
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

  constructor(private readonly options: RelaySessionApiOptions) {
    this.fetcher = options.fetch ?? fetch
    this.newKey = options.idempotencyKey ?? randomUUID
  }

  async start(input: StartSessionInput): Promise<RelaySessionReference> {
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

  async end(sessionId: string): Promise<void> {
    await this.request<void>(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
  }

  private async postSession(
    body: ReturnType<typeof buildStartSessionRequest>,
    idempotencyKey: string
  ): Promise<RelaySessionReference> {
    const value = await this.request<unknown>('/api/sessions', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body)
    })
    return this.decodeSession(value)
  }

  private decodeSession(value: unknown): RelaySessionReference {
    try {
      return decodeRelaySessionReference(value, this.options.apiUrl, this.options.allowedWsOrigins)
    } catch {
      throw new RelayHttpError('protocol_error')
    }
  }

  private async request<T>(path: string, init: RequestInit = {}, refreshed = false): Promise<T> {
    const token = await this.options.accessToken(refreshed)
    if (!token) throw new RelayHttpError('stale_token')
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${token}`)
    if (init.body !== undefined) headers.set('Content-Type', 'application/json')
    const response = await this.fetcher(`${this.options.apiUrl}${path}`, { ...init, headers })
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
    if (response.status === 401 && code === 'stale_token' && !refreshed) {
      return this.request<T>(path, init, true)
    }
    throw new RelayHttpError(code)
  }
}
