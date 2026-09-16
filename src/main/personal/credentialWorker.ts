import { app, safeStorage } from 'electron'
import { isExactCredentialWorkerParent, parentExecutablePath } from '../credentialWorkerParent'
import {
  PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES,
  parsePersonalCredentialWorkerRequest
} from './credentialHydration'
import { readOrMigratePersonalCredential, replacePersonalCredential } from './credentialStore'

export { isExactCredentialWorkerParent } from '../credentialWorkerParent'

export const PERSONAL_CREDENTIAL_WORKER_FLAG = '--jido-personal-credential-worker'

export function isCredentialWorkerInvocation(argv = process.argv): boolean {
  return argv.includes(PERSONAL_CREDENTIAL_WORKER_FLAG)
}

/** bootstrapの旧edition alias契約との互換名。 */
export const isCommercialCredentialWorkerInvocation = isCredentialWorkerInvocation

function response(apiKey: string | null): string {
  return JSON.stringify({ ok: true, apiKey })
}

function flushResponse(payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(payload, 'utf8', (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

function readRequestFromStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = ''
    let overflow = false
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      if (overflow) return
      raw += chunk
      if (Buffer.byteLength(raw, 'utf8') > PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES) {
        overflow = true
        raw = ''
        process.stdin.pause()
        reject(new Error('personal_credential_worker_request_too_large'))
      }
    })
    process.stdin.once('end', () => { if (!overflow) resolve(raw) })
    process.stdin.once('error', reject)
  })
}

/**
 * safeStorageの同期Keychain処理をmain threadから隔離する。API keyはbounded stdio pipeだけを
 * 通り、argv/env/logへは出さない。旧平文設定もworker内で暗号化をdurable化する。
 */
export async function runCredentialWorker(): Promise<void> {
  try {
    app.setActivationPolicy?.('prohibited')
    await app.whenReady()
    if (!isExactCredentialWorkerParent(parentExecutablePath(), process.execPath)) {
      app.exit(65)
      return
    }
    const request = parsePersonalCredentialWorkerRequest(await readRequestFromStdin())
    if (request.operation === 'write') {
      replacePersonalCredential(request.userDataPath, request.apiKey, safeStorage)
      await flushResponse(response(null))
      app.exit(0)
      return
    }
    const apiKey = readOrMigratePersonalCredential(request.userDataPath, safeStorage)
    await flushResponse(response(apiKey))
    app.exit(0)
  } catch {
    app.exit(66)
  }
}
