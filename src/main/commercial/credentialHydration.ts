import { dirname, isAbsolute, normalize } from 'node:path'

export interface CommercialStoredTokens {
  access_token: string
  refresh_token: string
}

export type CommercialCredentialStatus = 'loading' | 'available' | 'missing' | 'unavailable'

export interface CommercialCredentialSnapshot {
  credentialStatus: CommercialCredentialStatus
  tokens: CommercialStoredTokens | null
}

export type CommercialCredentialReader = (
  signal: AbortSignal
) => Promise<CommercialStoredTokens | null>

export interface CommercialCredentialWorkerRequest {
  schemaVersion: 1
  userDataPath: string
}

const CREDENTIAL_WORKER_REQUEST_MAX_BYTES = 8_192
const USER_DATA_PATH_MAX_BYTES = 4_096

const boundedToken = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 16_384

export function validCommercialStoredTokens(value: unknown): value is CommercialStoredTokens {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype) return false
  const input = value as Record<string, unknown>
  return Object.keys(input).length === 2 &&
    Object.hasOwn(input, 'access_token') && Object.hasOwn(input, 'refresh_token') &&
    boundedToken(input.access_token) && boundedToken(input.refresh_token)
}

export function parseCredentialWorkerEnvelope(raw: string): CommercialStoredTokens | null {
  if (Buffer.byteLength(raw, 'utf8') > 32_768) throw new Error('credential_worker_response_too_large')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('credential_worker_response_invalid')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) ||
    Object.getPrototypeOf(parsed) !== Object.prototype) {
    throw new Error('credential_worker_response_invalid')
  }
  const envelope = parsed as Record<string, unknown>
  if (Object.keys(envelope).length !== 2 || envelope.ok !== true || !Object.hasOwn(envelope, 'tokens')) {
    throw new Error('credential_worker_response_invalid')
  }
  if (envelope.tokens === null) return null
  if (!validCommercialStoredTokens(envelope.tokens)) throw new Error('credential_worker_response_invalid')
  return envelope.tokens
}

function validExactUserDataPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    Buffer.byteLength(value, 'utf8') <= USER_DATA_PATH_MAX_BYTES &&
    !value.includes('\0') && isAbsolute(value) && normalize(value) === value &&
    dirname(value) !== value
}

export function parseCredentialWorkerRequest(raw: string): CommercialCredentialWorkerRequest {
  if (Buffer.byteLength(raw, 'utf8') > CREDENTIAL_WORKER_REQUEST_MAX_BYTES) {
    throw new Error('credential_worker_request_too_large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('credential_worker_request_invalid')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) ||
    Object.getPrototypeOf(parsed) !== Object.prototype) {
    throw new Error('credential_worker_request_invalid')
  }
  const request = parsed as Record<string, unknown>
  if (Object.keys(request).length !== 2 || request.schemaVersion !== 1 ||
    !Object.hasOwn(request, 'userDataPath') || !validExactUserDataPath(request.userDataPath)) {
    throw new Error('credential_worker_request_invalid')
  }
  return { schemaVersion: 1, userDataPath: request.userDataPath }
}

export function encodeCredentialWorkerRequest(userDataPath: string): string {
  return JSON.stringify(parseCredentialWorkerRequest(JSON.stringify({
    schemaVersion: 1,
    userDataPath
  })))
}

/**
 * S55: timeout owns state publication, while AbortSignal asks the isolated
 * process to stop. A late reader completion has no callback into this class.
 */
export class CommercialCredentialHydrator {
  private generation = 0
  private state: CommercialCredentialSnapshot = { credentialStatus: 'loading', tokens: null }

  constructor(
    private readonly read: CommercialCredentialReader,
    private readonly onAccepted: (tokens: CommercialStoredTokens) => void = () => undefined
  ) {}

  snapshot(): CommercialCredentialSnapshot {
    return {
      credentialStatus: this.state.credentialStatus,
      tokens: this.state.tokens ? { ...this.state.tokens } : null
    }
  }

  install(tokens: CommercialStoredTokens): void {
    if (!validCommercialStoredTokens(tokens)) return
    this.generation++
    this.state = { credentialStatus: 'available', tokens: { ...tokens } }
  }

  clear(): void {
    this.generation++
    this.state = { credentialStatus: 'missing', tokens: null }
  }

  async hydrate(timeoutMs: number): Promise<CommercialCredentialSnapshot> {
    const generation = ++this.generation
    this.state = { credentialStatus: 'loading', tokens: null }
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const reader = Promise.resolve()
      .then(() => this.read(abort.signal))
      .then((tokens) => ({ kind: 'read' as const, tokens }))
      .catch(() => ({ kind: 'failed' as const }))
    const timeout = new Promise<{ kind: 'timeout' }>((resolve) => {
      timer = setTimeout(() => {
        abort.abort()
        resolve({ kind: 'timeout' })
      }, Math.max(1, timeoutMs))
    })
    const result = await Promise.race([reader, timeout])
    if (timer !== undefined) clearTimeout(timer)
    if (generation !== this.generation) return this.snapshot()
    if (result.kind === 'read') {
      if (result.tokens) {
        this.state = { credentialStatus: 'available', tokens: { ...result.tokens } }
        this.onAccepted({ ...result.tokens })
      } else {
        this.state = { credentialStatus: 'missing', tokens: null }
      }
    } else {
      this.state = { credentialStatus: 'unavailable', tokens: null }
    }
    return this.snapshot()
  }
}
