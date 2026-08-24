import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { BillingNotificationDedupeStore } from '../src/main/billing/notificationStore'

describe('T103 durable OS notification dedupe', () => {
  it('meetingId:cloudGeneration:eventKindでA/B会議は各1回、A内retryとprocess restartは追加0にする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-billing-notification-'))
    const path = join(dir, 'dedupe.json')
    try {
      const first = new BillingNotificationDedupeStore(path)
      expect(first.claim({ meetingId: 'meeting-A', cloudGeneration: 1, eventKind: 'warning-10' })).toBe(true)
      expect(first.claim({ meetingId: 'meeting-A', cloudGeneration: 1, eventKind: 'warning-10' })).toBe(false)
      expect(first.claim({ meetingId: 'meeting-A', cloudGeneration: 1, eventKind: 'exhausted' })).toBe(true)
      expect(first.claim({ meetingId: 'meeting-B', cloudGeneration: 1, eventKind: 'warning-10' })).toBe(true)
      expect(first.claim({ meetingId: 'meeting-A', cloudGeneration: 2, eventKind: 'warning-10' })).toBe(true)

      const restarted = new BillingNotificationDedupeStore(path)
      expect(restarted.claim({ meetingId: 'meeting-A', cloudGeneration: 1, eventKind: 'warning-10' })).toBe(false)
      expect(restarted.claim({ meetingId: 'meeting-B', cloudGeneration: 1, eventKind: 'exhausted' })).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('cloud epochのないlocal会議もmeetingId単独fallbackで通知を1回にする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-billing-notification-local-'))
    const path = join(dir, 'dedupe.json')
    try {
      const first = new BillingNotificationDedupeStore(path)
      expect(first.claim({ meetingId: 'meeting-local', cloudGeneration: null, eventKind: 'warning-10' })).toBe(true)
      expect(first.claim({ meetingId: 'meeting-local', cloudGeneration: null, eventKind: 'warning-10' })).toBe(false)
      expect(first.claim({ meetingId: 'meeting-local', cloudGeneration: null, eventKind: 'exhausted' })).toBe(true)

      const restarted = new BillingNotificationDedupeStore(path)
      expect(restarted.claim({ meetingId: 'meeting-local', cloudGeneration: null, eventKind: 'warning-10' })).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
