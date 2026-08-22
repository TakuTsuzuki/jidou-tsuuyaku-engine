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
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

import type {
  PersistedPurchaseAttempt,
  PurchaseStore
} from './purchaseCoordinator'

interface SafeStoragePort {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

interface PurchaseStoreFile {
  version: 1
  attempts: PersistedPurchaseAttempt[]
}

function validAttempt(value: unknown): value is PersistedPurchaseAttempt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const attempt = value as Partial<PersistedPurchaseAttempt>
  return /^acct_[a-f0-9]{64}$/u.test(attempt.accountBinding ?? '') &&
    typeof attempt.idempotencyKey === 'string' && attempt.idempotencyKey.length > 0 &&
    typeof attempt.catalogEtag === 'string' && /^"[^"\r\n]+"$/u.test(attempt.catalogEtag) &&
    typeof attempt.catalogSnapshotHash === 'string' && /^[a-f0-9]{64}$/u.test(attempt.catalogSnapshotHash) &&
    typeof attempt.createdAt === 'number' && Number.isFinite(attempt.createdAt) &&
    (attempt.purchaseAttemptId === null || typeof attempt.purchaseAttemptId === 'string') &&
    typeof attempt.creditedNotified === 'boolean'
}

/** Encrypted, account-HMAC keyed active-attempt store. URL/token/provider payloads are never accepted. */
export class SafeStoragePurchaseStore implements PurchaseStore {
  constructor(
    private readonly path: string,
    private readonly safeStorage: SafeStoragePort
  ) {}

  read(accountBinding: string): PersistedPurchaseAttempt | null {
    return this.readAll().find((attempt) => attempt.accountBinding === accountBinding) ?? null
  }

  write(value: PersistedPurchaseAttempt): void {
    if (!validAttempt(value)) throw new Error('invalid_purchase_store_record')
    const attempts = this.readAll().filter((attempt) => attempt.accountBinding !== value.accountBinding)
    if (attempts.length >= 3) {
      const terminal = attempts
        .filter((attempt) => attempt.state === 'credited' || attempt.state === 'expired')
        .sort((left, right) => left.createdAt - right.createdAt)[0]
      if (!terminal) throw new Error('purchase_account_limit')
      attempts.splice(attempts.findIndex((attempt) => attempt.accountBinding === terminal.accountBinding), 1)
    }
    attempts.push(structuredClone(value))
    this.writeAll(attempts)
  }

  clear(accountBinding: string): void {
    const next = this.readAll().filter((attempt) => attempt.accountBinding !== accountBinding)
    if (next.length === 0) {
      try {
        unlinkSync(this.path)
        this.fsyncDirectory()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      return
    }
    this.writeAll(next)
  }

  private readAll(): PersistedPurchaseAttempt[] {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('purchase_store_unavailable')
    try {
      const parsed = JSON.parse(this.safeStorage.decryptString(readFileSync(this.path))) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('purchase_store_corrupt')
      }
      const file = parsed as Partial<PurchaseStoreFile>
      if (file.version !== 1 || !Array.isArray(file.attempts) || !file.attempts.every(validAttempt)) {
        throw new Error('purchase_store_corrupt')
      }
      return structuredClone(file.attempts)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      if (error instanceof Error && error.message === 'purchase_store_corrupt') throw error
      throw new Error('purchase_store_corrupt')
    }
  }

  private writeAll(attempts: PersistedPurchaseAttempt[]): void {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('purchase_store_unavailable')
    const directory = dirname(this.path)
    mkdirSync(directory, { recursive: true })
    const file: PurchaseStoreFile = { version: 1, attempts }
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, this.safeStorage.encryptString(JSON.stringify(file)), { mode: 0o600, flag: 'wx' })
      const descriptor = openSync(temporary, 'r')
      try {
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
      renameSync(temporary, this.path)
      this.fsyncDirectory()
    } catch (error) {
      try {
        unlinkSync(temporary)
      } catch {
        // The temp may not exist yet or rename may already have committed it.
      }
      throw error
    }
  }

  private fsyncDirectory(): void {
    const descriptor = openSync(dirname(this.path), 'r')
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}
