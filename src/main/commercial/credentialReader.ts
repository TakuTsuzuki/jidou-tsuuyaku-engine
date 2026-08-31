import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { app } from 'electron'
import {
  encodeCredentialWorkerRequest,
  parseCredentialWorkerEnvelope,
  type CommercialCredentialReader,
  type CommercialStoredTokens
} from './credentialHydration'
import { COMMERCIAL_CREDENTIAL_WORKER_FLAG } from './credentialWorker'

type SpawnCredentialWorker = () => ChildProcessWithoutNullStreams

export function readCommercialCredentialInWorker(
  signal: AbortSignal,
  spawnWorker: SpawnCredentialWorker = () => spawn(
    process.execPath,
    app.isPackaged
      ? [COMMERCIAL_CREDENTIAL_WORKER_FLAG]
      : [app.getAppPath(), COMMERCIAL_CREDENTIAL_WORKER_FLAG],
    { stdio: ['pipe', 'pipe', 'pipe'], env: process.env }
  )
): Promise<CommercialStoredTokens | null> {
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
      finish(() => reject(new Error('credential_worker_aborted')))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) return onAbort()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > 32_768) {
        child.kill('SIGKILL')
        finish(() => reject(new Error('credential_worker_response_too_large')))
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
      if (stderrBytes > 4_096) {
        child.kill('SIGKILL')
        finish(() => reject(new Error('credential_worker_stderr_too_large')))
      }
    })
    child.stdin.once('error', (error) => finish(() => reject(error)))
    child.once('error', (error) => finish(() => reject(error)))
    child.once('exit', (code) => {
      if (code !== 0) return finish(() => reject(new Error('credential_worker_failed')))
      finish(() => {
        try { resolve(parseCredentialWorkerEnvelope(stdout)) } catch (error) { reject(error) }
      })
    })
    try {
      child.stdin.end(encodeCredentialWorkerRequest(app.getPath('userData')), 'utf8')
    } catch (error) {
      child.kill('SIGKILL')
      finish(() => reject(error))
    }
  })
}

export const commercialCredentialReader: CommercialCredentialReader =
  (signal) => readCommercialCredentialInWorker(signal)
