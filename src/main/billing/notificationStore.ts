import { randomUUID } from 'node:crypto'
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

export interface BillingNotificationIdentity {
  meetingId: string
  cloudGeneration: number | null
  eventKind: 'warning-10' | 'exhausted'
}

const MAX_KEYS = 512

function keyOf(identity: BillingNotificationIdentity): string | null {
  if (!identity.meetingId || identity.meetingId.length > 255 ||
    (identity.cloudGeneration !== null &&
      (!Number.isSafeInteger(identity.cloudGeneration) || identity.cloudGeneration < 1))) return null
  return `${identity.meetingId}:${identity.cloudGeneration ?? 'local'}:${identity.eventKind}`
}

/** Main-owned UI notification memory. Contains no account, provider, or purchase transport. */
export class BillingNotificationDedupeStore {
  constructor(private readonly path: string) {}

  claim(identity: BillingNotificationIdentity): boolean {
    const key = keyOf(identity)
    if (!key) return false
    const current = this.read()
    if (!current || current.includes(key)) return false
    const next = [...current, key].slice(-MAX_KEYS)
    return this.write(next)
  }

  private read(): string[] | null {
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
      if (typeof parsed !== 'object' || parsed === null ||
        !Array.isArray((parsed as { keys?: unknown }).keys) ||
        !(parsed as { keys: unknown[] }).keys.every((value) => typeof value === 'string')) return null
      return [...new Set((parsed as { keys: string[] }).keys)].slice(-MAX_KEYS)
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
    }
  }

  private write(keys: readonly string[]): boolean {
    const directory = dirname(this.path)
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`
    let file: number | null = null
    let directoryHandle: number | null = null
    try {
      mkdirSync(directory, { recursive: true })
      file = openSync(temporary, 'wx', 0o600)
      writeFileSync(file, `${JSON.stringify({ version: 1, keys })}\n`, 'utf8')
      fsyncSync(file)
      closeSync(file)
      file = null
      renameSync(temporary, this.path)
      directoryHandle = openSync(directory, 'r')
      fsyncSync(directoryHandle)
      closeSync(directoryHandle)
      directoryHandle = null
      return true
    } catch {
      return false
    } finally {
      if (file !== null) try { closeSync(file) } catch { /* already closed */ }
      if (directoryHandle !== null) try { closeSync(directoryHandle) } catch { /* already closed */ }
      try { unlinkSync(temporary) } catch { /* renamed or never created */ }
    }
  }
}
