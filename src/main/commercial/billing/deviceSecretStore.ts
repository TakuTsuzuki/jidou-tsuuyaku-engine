import { randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname } from 'node:path'

export interface DeviceSecretSafeStorage {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export class PurchaseDeviceSecretStore {
  constructor(
    private readonly path: string,
    private readonly storage: DeviceSecretSafeStorage,
    private readonly randomSecret: () => Buffer = () => randomBytes(32)
  ) {}

  readOrCreate(): Buffer | null {
    if (!this.storage.isEncryptionAvailable()) return null
    try {
      const decoded = Buffer.from(this.storage.decryptString(readFileSync(this.path)), 'base64')
      return decoded.byteLength === 32 ? decoded : null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
    }

    const secret = this.randomSecret()
    if (secret.byteLength !== 32) return null
    const directory = dirname(this.path)
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    let file: number | null = null
    let directoryHandle: number | null = null
    try {
      mkdirSync(directory, { recursive: true })
      const encrypted = this.storage.encryptString(secret.toString('base64'))
      file = openSync(temporary, 'wx', 0o600)
      writeFileSync(file, encrypted)
      fsyncSync(file)
      closeSync(file)
      file = null
      renameSync(temporary, this.path)
      directoryHandle = openSync(directory, 'r')
      fsyncSync(directoryHandle)
      closeSync(directoryHandle)
      directoryHandle = null
      return secret
    } catch {
      return null
    } finally {
      if (file !== null) {
        try { closeSync(file) } catch { /* already closed */ }
      }
      if (directoryHandle !== null) {
        try { closeSync(directoryHandle) } catch { /* already closed */ }
      }
      try { unlinkSync(temporary) } catch { /* renamed or never created */ }
    }
  }
}
