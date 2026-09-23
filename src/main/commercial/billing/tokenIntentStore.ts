import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
export interface TokenPurchaseIntent { sku: string; key: string }
/** Persists only the retry intent, never a bearer token or Checkout URL. Account + API scoped. */
export class TokenIntentStore {
  constructor(private readonly directory: string, private readonly encryption: {
    isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string
  }) {}
  private path(binding: string): string {
    return join(this.directory, createHash('sha256').update(binding).digest('hex') + '.bin')
  }
  read(binding: string): TokenPurchaseIntent | null {
    let bytes: Buffer
    try { bytes = readFileSync(this.path(binding)) }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e }
    if (!this.encryption.isEncryptionAvailable()) throw new Error('purchase_storage_unavailable')
    const value = JSON.parse(this.encryption.decryptString(bytes))
    if (value === null) return null
    if (typeof value?.sku !== 'string' || !value.sku || value.sku.length > 128 ||
      typeof value.key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value.key)) throw new Error('invalid_purchase_intent')
    return { sku: value.sku, key: value.key }
  }
  write(binding: string, intent: TokenPurchaseIntent | null): void {
    if (!this.encryption.isEncryptionAvailable()) throw new Error('purchase_storage_unavailable')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const path = this.path(binding), temporary = `${path}.tmp`
    writeFileSync(temporary, this.encryption.encryptString(JSON.stringify(intent)), { mode: 0o600, flush: true })
    renameSync(temporary, path)
  }
}
