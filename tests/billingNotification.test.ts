import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BillingNotificationDedupeStore,
  CreditExpiryNotificationDedupeStore,
  creditExpiryNotificationPresentation
} from '../src/main/billing/notificationStore'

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

describe('Q24 credit expiry app-start notifications', () => {
  it('P14D/P3Dを別の通知として各1回だけdurable claimする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-credit-expiry-notification-'))
    const path = join(dir, 'dedupe.json')
    const base = { grantId: '42', expiresAt: '2026-09-12T00:00:00Z' }
    try {
      const first = new CreditExpiryNotificationDedupeStore(path)
      expect(first.claim({ ...base, noticeWindow: 'P14D' })).toBe(true)
      expect(first.claim({ ...base, noticeWindow: 'P14D' })).toBe(false)
      expect(first.claim({ ...base, noticeWindow: 'P3D' })).toBe(true)
      const restarted = new CreditExpiryNotificationDedupeStore(path)
      expect(restarted.claim({ ...base, noticeWindow: 'P14D' })).toBe(false)
      expect(restarted.claim({ ...base, noticeWindow: 'P3D' })).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exact 14日/3日と到達非保証を同じpresentationからapp/macOS用に作る', () => {
    const fourteen = creditExpiryNotificationPresentation({
      grantId: '7', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P14D'
    })
    const three = creditExpiryNotificationPresentation({
      grantId: '7', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P3D'
    })
    expect(fourteen).toMatchObject({ daysBefore: 14, title: 'クレジット失効の14日前です' })
    expect(three).toMatchObject({ daysBefore: 3, title: 'クレジット失効の3日前です' })
    expect(fourteen?.message).toContain('到達は保証されません')
    const english = creditExpiryNotificationPresentation({
      grantId: '7', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P14D'
    }, 'en-US')
    expect(english).toMatchObject({ daysBefore: 14, title: 'Credit expires in 14 days' })
    expect(english?.message).toContain('delivery is not guaranteed')
    expect(english?.message).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/u)
  })

  it('invalid grant/date/windowはclaimもpresentationも0にする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-credit-expiry-invalid-'))
    try {
      const store = new CreditExpiryNotificationDedupeStore(join(dir, 'dedupe.json'))
      expect(store.claim({ grantId: '0', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P14D' })).toBe(false)
      expect(store.claim({ grantId: '7', expiresAt: 'invalid', noticeWindow: 'P3D' })).toBe(false)
      expect(store.claim({ grantId: '7', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P7D' } as never)).toBe(false)
      expect(creditExpiryNotificationPresentation({
        grantId: '7', expiresAt: '2026-09-12T00:00:00Z', noticeWindow: 'P7D'
      } as never)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
