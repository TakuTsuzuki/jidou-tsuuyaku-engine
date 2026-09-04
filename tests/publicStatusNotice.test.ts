import { describe, expect, it } from 'vitest'
import { toPublicStatusNotice } from '../src/main/publicStatusNotice'

describe('renderer-facing operational notice boundary', () => {
  it.each([
    'Command failed: /Users/taku/private/helper --token secret',
    '開始に失敗しました: https://internal.example/api?key=abc',
    'TypeError at /private/tmp/runtime.ts:42',
    'provider_body={"customer_id":"cus_secret"}',
    '\\Users\\name\\AppData\\secret.exe'
  ])('never interpolates arbitrary diagnostic payload: %s', (raw) => {
    const result = toPublicStatusNotice(raw, 123)
    expect(result).toEqual({
      code: 'system',
      severity: 'warning',
      messageId: 'system-check-failed',
      occurredAt: 123
    })
    expect(JSON.stringify(result)).not.toContain(raw)
  })

  it('maps known semantics to fixed copy without carrying a dynamic suffix', () => {
    const raw = '議事録を保存しました → /Users/taku/Confidential/meeting.md'
    const result = toPublicStatusNotice(raw, 456)
    expect(result).toMatchObject({ code: 'meeting', severity: 'success', messageId: 'minutes-saved' })
    expect(JSON.stringify(result)).not.toContain('/Users/')
  })
})
