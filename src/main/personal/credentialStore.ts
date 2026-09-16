import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync
} from 'node:fs'
import { join } from 'node:path'
import { validPersonalOpenAiApiKey } from './credentialHydration'

export interface PersonalSafeStoragePort {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

function writeDurableTemporary(path: string, bytes: Uint8Array): string {
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    writeSync(fd, Buffer.from(bytes))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  return temporary
}

function publishNoReplace(path: string, bytes: Uint8Array): boolean {
  const temporary = writeDurableTemporary(path, bytes)
  try {
    // link(2) atomically fails with EEXIST instead of replacing a newer explicit key.
    linkSync(temporary, path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  } finally {
    try { unlinkSync(temporary) } catch { /* best-effort temporary cleanup */ }
  }
}

function replaceAtomic(path: string, bytes: Uint8Array): void {
  const temporary = writeDurableTemporary(path, bytes)
  try {
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* best-effort temporary cleanup */ }
    throw error
  }
}

export function readOrMigratePersonalCredential(
  userDataPath: string,
  storage: PersonalSafeStoragePort
): string | null {
  const credential = join(userDataPath, 'openai-api-key.bin')
  if (existsSync(credential)) {
    if (!storage.isEncryptionAvailable()) throw new Error('safe_storage_unavailable')
    const apiKey = storage.decryptString(readFileSync(credential)).trim()
    return validPersonalOpenAiApiKey(apiKey) ? apiKey : null
  }

  const settingsPath = join(userDataPath, 'settings.json')
  if (!existsSync(settingsPath)) return null
  const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
  const legacy = typeof raw.openaiApiKey === 'string' ? raw.openaiApiKey.trim() : ''
  if (!validPersonalOpenAiApiKey(legacy)) return null
  if (!storage.isEncryptionAvailable()) throw new Error('safe_storage_unavailable')

  const published = publishNoReplace(credential, storage.encryptString(legacy))
  // A concurrent explicit write is canonical; never return the stale legacy snapshot.
  const canonical = published
    ? legacy
    : storage.decryptString(readFileSync(credential)).trim()
  return validPersonalOpenAiApiKey(canonical) ? canonical : null
}

export function replacePersonalCredential(
  userDataPath: string,
  apiKey: string,
  storage: PersonalSafeStoragePort
): void {
  if (apiKey.length > 16_384 || apiKey.includes('\0')) {
    throw new Error('personal_credential_invalid')
  }
  const credential = join(userDataPath, 'openai-api-key.bin')
  if (apiKey.trim() === '') {
    // AP-94: 削除を「空文字の暗号blob」として残すと、次回起動の「未設定」判定にKeychain復号
    // (=許可ダイアログ)が必要になり、拒否すると「読み出せません」と誤表示する。blobを消す。
    try {
      unlinkSync(credential)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return
  }
  if (!storage.isEncryptionAvailable()) throw new Error('safe_storage_unavailable')
  replaceAtomic(credential, storage.encryptString(apiKey.trim()))
}
