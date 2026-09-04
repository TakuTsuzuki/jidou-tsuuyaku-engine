import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { app } from 'electron'
import {
  PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES,
  encodePersonalCredentialWorkerRequest,
  encodePersonalCredentialWriteRequest,
  parsePersonalCredentialWorkerEnvelope,
  type PersonalCredentialReader
} from './credentialHydration'
import { PERSONAL_CREDENTIAL_WORKER_FLAG } from './credentialWorker'

export type SpawnCredentialWorker = () => ChildProcessWithoutNullStreams

function credentialWorkerEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  // The isolated worker receives/returns credentials through bounded stdio pipes only.
  // A development fallback key is neither needed nor admitted in the worker environment.
  delete environment.OPENAI_API_KEY
  return environment
}

function invokePersonalCredentialWorker(
  request: string,
  signal: AbortSignal,
  spawnWorker: SpawnCredentialWorker = () => spawn(
    process.execPath,
    app.isPackaged
      ? [PERSONAL_CREDENTIAL_WORKER_FLAG]
      : [app.getAppPath(), PERSONAL_CREDENTIAL_WORKER_FLAG],
    { stdio: ['pipe', 'pipe', 'pipe'], env: credentialWorkerEnvironment() }
  )
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = spawnWorker()
    let stdout = ''
    let stderrBytes = 0
    let settled = false
    const finish = (operation: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      operation()
    }
    const onAbort = (): void => {
      child.kill('SIGKILL')
      finish(() => reject(new Error('personal_credential_worker_aborted')))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) return onAbort()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES) {
        child.kill('SIGKILL')
        finish(() => reject(new Error('personal_credential_worker_response_too_large')))
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
      if (stderrBytes > 4_096) {
        child.kill('SIGKILL')
        finish(() => reject(new Error('personal_credential_worker_stderr_too_large')))
      }
    })
    child.stdin.once('error', (error) => finish(() => reject(error)))
    child.once('error', (error) => finish(() => reject(error)))
    // `close` is emitted only after stdio streams have closed; `exit` can race the
    // final stdout chunk and would turn a valid boundary-size key into a false failure.
    child.once('close', (code) => {
      if (code !== 0) return finish(() => reject(new Error('personal_credential_worker_failed')))
      finish(() => {
        try { resolve(parsePersonalCredentialWorkerEnvelope(stdout)) } catch (error) { reject(error) }
      })
    })
    try {
      child.stdin.end(request, 'utf8')
    } catch (error) {
      child.kill('SIGKILL')
      finish(() => reject(error))
    }
  })
}

export function readPersonalCredentialInWorker(
  signal: AbortSignal,
  spawnWorker?: SpawnCredentialWorker
): Promise<string | null> {
  return invokePersonalCredentialWorker(
    encodePersonalCredentialWorkerRequest(app.getPath('userData')),
    signal,
    spawnWorker
  )
}

export async function writePersonalCredentialInWorker(
  apiKey: string,
  signal: AbortSignal,
  spawnWorker?: SpawnCredentialWorker
): Promise<void> {
  const response = await invokePersonalCredentialWorker(
    encodePersonalCredentialWriteRequest(app.getPath('userData'), apiKey),
    signal,
    spawnWorker
  )
  if (response !== null) throw new Error('personal_credential_worker_write_response_invalid')
}

export const personalCredentialReader: PersonalCredentialReader =
  (signal) => readPersonalCredentialInWorker(signal)
