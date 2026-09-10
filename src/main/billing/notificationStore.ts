import { uiText, resolveUiLanguage } from '@shared/uiLanguage'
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

class DurableNotificationKeyStore {
  constructor(private readonly path: string) {}

  claim(key: string): boolean {
    if (!key || key.length > 1_024) return false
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

/** Main-owned UI notification memory. Contains no account, provider, or purchase transport. */
export class BillingNotificationDedupeStore {
  private readonly keys: DurableNotificationKeyStore

  constructor(path: string) { this.keys = new DurableNotificationKeyStore(path) }

  claim(identity: BillingNotificationIdentity): boolean {
    const key = keyOf(identity)
    return key !== null && this.keys.claim(`meeting:${key}`)
  }
}

export interface CreditExpiryNotificationIdentity {
  grantId: string
  expiresAt: string
  noticeWindow: 'P14D' | 'P3D'
}

export interface CreditExpiryNotificationPresentation {
  daysBefore: 14 | 3
  title: string
  message: string
}

/** Q24 fixed projection used by both in-app and macOS notification consumers. */
export function creditExpiryNotificationPresentation(
  identity: CreditExpiryNotificationIdentity,
  locale = 'ja-JP'
): CreditExpiryNotificationPresentation | null {
  if (!/^[1-9]\d*$/u.test(identity.grantId) || !Number.isFinite(Date.parse(identity.expiresAt)) ||
    (identity.noticeWindow !== 'P14D' && identity.noticeWindow !== 'P3D')) return null
  const daysBefore = identity.noticeWindow === 'P14D' ? 14 : 3
  const expires = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date(identity.expiresAt))
  const t = uiText.bind(null, resolveUiLanguage('system', locale))
  return {
    daysBefore,
    title: t("クレジット失効の{0}日前です", "Credit expires in {0} days", { 0: daysBefore }),
    message: t("クレジットの失効まで{0}日です（{1}）。起動時の最善努力通知で、到達は保証されません。", "Credit expires in {0} days ({1}). This is a best-effort notification shown when the app starts; delivery is not guaranteed.", { 0: daysBefore, 1: expires })
  }
}

/** Durable app-start dedupe. Contains only server-issued content-free expiry facts. */
export class CreditExpiryNotificationDedupeStore {
  private readonly keys: DurableNotificationKeyStore

  constructor(path: string) {
    this.keys = new DurableNotificationKeyStore(path)
  }

  claim(identity: CreditExpiryNotificationIdentity): boolean {
    if (!creditExpiryNotificationPresentation(identity)) return false
    return this.keys.claim(
      `credit:${identity.grantId}:${identity.expiresAt}:${identity.noticeWindow}`
    )
  }
}
