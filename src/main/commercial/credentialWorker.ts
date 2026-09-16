import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { isExactCredentialWorkerParent, parentExecutablePath } from '../credentialWorkerParent'
import { parseCredentialWorkerRequest, validCommercialStoredTokens } from './credentialHydration'

export { isExactCredentialWorkerParent } from '../credentialWorkerParent'

export const COMMERCIAL_CREDENTIAL_WORKER_FLAG = '--jido-commercial-credential-worker'

export function isCommercialCredentialWorkerInvocation(argv = process.argv): boolean {
  return argv.includes(COMMERCIAL_CREDENTIAL_WORKER_FLAG)
}

export const isCredentialWorkerInvocation = isCommercialCredentialWorkerInvocation

function response(tokens: unknown): string {
  return JSON.stringify({ ok: true, tokens: validCommercialStoredTokens(tokens) ? tokens : null })
}

function readRequestFromStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = ''
    let overflow = false
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      if (overflow) return
      raw += chunk
      if (Buffer.byteLength(raw, 'utf8') > 8_192) {
        overflow = true
        raw = ''
        process.stdin.pause()
        reject(new Error('credential_worker_request_too_large'))
      }
    })
    process.stdin.once('end', () => { if (!overflow) resolve(raw) })
    process.stdin.once('error', reject)
  })
}

export async function runCredentialWorker(): Promise<void> {
  try {
    app.setActivationPolicy?.('prohibited')
    await app.whenReady()
    if (!isExactCredentialWorkerParent(parentExecutablePath(), process.execPath)) {
      app.exit(65)
      return
    }
    const { userDataPath: userData } = parseCredentialWorkerRequest(await readRequestFromStdin())
    const signedOut = join(userData, 'commercial-auth-signed-out.json')
    const credential = join(userData, 'commercial-auth.bin')
    if (existsSync(signedOut) || !existsSync(credential)) {
      process.stdout.write(response(null))
      app.exit(0)
      return
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('safe_storage_unavailable')
    const tokens = JSON.parse(safeStorage.decryptString(readFileSync(credential))) as unknown
    if (!validCommercialStoredTokens(tokens)) throw new Error('credential_invalid')
    process.stdout.write(response(tokens))
    app.exit(0)
  } catch {
    app.exit(66)
  }
}
