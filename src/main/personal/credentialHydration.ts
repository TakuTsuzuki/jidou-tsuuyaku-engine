import { dirname, isAbsolute, normalize } from 'node:path'

export type PersonalCredentialStatus = 'loading' | 'available' | 'missing' | 'unavailable'

export interface PersonalCredentialSnapshot {
  credentialStatus: PersonalCredentialStatus
  apiKey: string | null
}

export type PersonalCredentialReader = (signal: AbortSignal) => Promise<string | null>

export type PersonalCredentialWorkerRequest =
  | { schemaVersion: 1; operation: 'read'; userDataPath: string }
  | { schemaVersion: 1; operation: 'write'; userDataPath: string; apiKey: string }

// A 16 KiB key can expand to almost 6x in JSON when every UTF-16 code unit needs
// escaping. Keep one shared hard ceiling across encoder, worker stdin and stdout.
export const PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES = 131_072
const USER_DATA_PATH_MAX_BYTES = 4_096
export const OPENAI_API_KEY_MAX_LENGTH = 16_384

export function validPersonalOpenAiApiKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= OPENAI_API_KEY_MAX_LENGTH
}

export function parsePersonalCredentialWorkerEnvelope(raw: string): string | null {
  if (Buffer.byteLength(raw, 'utf8') > PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES) {
    throw new Error('personal_credential_worker_response_too_large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('personal_credential_worker_response_invalid')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) ||
    Object.getPrototypeOf(parsed) !== Object.prototype) {
    throw new Error('personal_credential_worker_response_invalid')
  }
  const envelope = parsed as Record<string, unknown>
  if (Object.keys(envelope).length !== 2 || envelope.ok !== true || !Object.hasOwn(envelope, 'apiKey')) {
    throw new Error('personal_credential_worker_response_invalid')
  }
  if (envelope.apiKey === null) return null
  if (!validPersonalOpenAiApiKey(envelope.apiKey)) {
    throw new Error('personal_credential_worker_response_invalid')
  }
  return envelope.apiKey.trim()
}

function validExactUserDataPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    Buffer.byteLength(value, 'utf8') <= USER_DATA_PATH_MAX_BYTES &&
    !value.includes('\0') && isAbsolute(value) && normalize(value) === value &&
    dirname(value) !== value
}

export function parsePersonalCredentialWorkerRequest(raw: string): PersonalCredentialWorkerRequest {
  if (Buffer.byteLength(raw, 'utf8') > PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES) {
    throw new Error('personal_credential_worker_request_too_large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('personal_credential_worker_request_invalid')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) ||
    Object.getPrototypeOf(parsed) !== Object.prototype) {
    throw new Error('personal_credential_worker_request_invalid')
  }
  const request = parsed as Record<string, unknown>
  if (request.schemaVersion !== 1 || !Object.hasOwn(request, 'userDataPath') ||
    !validExactUserDataPath(request.userDataPath)) {
    throw new Error('personal_credential_worker_request_invalid')
  }
  if (request.operation === 'read' && Object.keys(request).length === 3) {
    return { schemaVersion: 1, operation: 'read', userDataPath: request.userDataPath }
  }
  if (request.operation === 'write' && Object.keys(request).length === 4 &&
    typeof request.apiKey === 'string' && request.apiKey.length <= OPENAI_API_KEY_MAX_LENGTH &&
    !request.apiKey.includes('\0')) {
    return {
      schemaVersion: 1,
      operation: 'write',
      userDataPath: request.userDataPath,
      apiKey: request.apiKey
    }
  }
  throw new Error('personal_credential_worker_request_invalid')
}

export function encodePersonalCredentialWorkerRequest(userDataPath: string): string {
  return JSON.stringify(parsePersonalCredentialWorkerRequest(JSON.stringify({
    schemaVersion: 1,
    operation: 'read',
    userDataPath
  })))
}

export function encodePersonalCredentialWriteRequest(userDataPath: string, apiKey: string): string {
  return JSON.stringify(parsePersonalCredentialWorkerRequest(JSON.stringify({
    schemaVersion: 1,
    operation: 'write',
    userDataPath,
    apiKey
  })))
}

/**
 * PersonalのKeychain readもCommercialと同じdeadline/generation境界へ閉じる。
 * timeout後のworker結果は呼出側へ戻さない。
 */
export class PersonalCredentialHydrator {
  private generation = 0
  private state: PersonalCredentialSnapshot = { credentialStatus: 'loading', apiKey: null }
  private activeAbort: AbortController | null = null

  constructor(private readonly read: PersonalCredentialReader) {}

  snapshot(): PersonalCredentialSnapshot {
    return { ...this.state }
  }

  cancel(): void {
    this.generation++
    this.activeAbort?.abort()
    this.activeAbort = null
    this.state = { credentialStatus: 'unavailable', apiKey: null }
  }

  async hydrate(timeoutMs: number): Promise<PersonalCredentialSnapshot> {
    const generation = ++this.generation
    this.state = { credentialStatus: 'loading', apiKey: null }
    const abort = new AbortController()
    this.activeAbort?.abort()
    this.activeAbort = abort
    let timer: ReturnType<typeof setTimeout> | undefined
    const reader = Promise.resolve()
      .then(() => this.read(abort.signal))
      .then((apiKey) => ({ kind: 'read' as const, apiKey }))
      .catch(() => ({ kind: 'failed' as const }))
    const timeout = new Promise<{ kind: 'timeout' }>((resolve) => {
      timer = setTimeout(() => {
        abort.abort()
        resolve({ kind: 'timeout' })
      }, Math.max(1, timeoutMs))
    })
    const result = await Promise.race([reader, timeout])
    if (timer !== undefined) clearTimeout(timer)
    if (this.activeAbort === abort) this.activeAbort = null
    if (generation !== this.generation) return this.snapshot()
    if (result.kind === 'read') {
      this.state = result.apiKey
        ? { credentialStatus: 'available', apiKey: result.apiKey }
        : { credentialStatus: 'missing', apiKey: null }
    } else {
      this.state = { credentialStatus: 'unavailable', apiKey: null }
    }
    return this.snapshot()
  }
}
