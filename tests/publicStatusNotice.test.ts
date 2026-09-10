import { describe, expect, it } from 'vitest'
import { UI_LANGUAGES } from '../src/shared/uiLanguage'
import { operationalNoticeText } from '../src/shared/uiMessages'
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

  it.each([
    ['⚠ 保存先の空き容量が500MB未満です。会議は継続しますが、不要な会議音声を削除してください。', 'meeting-storage-low', 'warning'],
    ['録音ジャーナルを作成できません: ENOSPC /private/meeting-log', 'meeting-log-create-failed', 'error'],
    ['終了時の一部翻訳を確定できず、未完了として保存しました。', 'terminal-translation-incomplete', 'warning'],
    ['無音が続いたため、入力を終了しました。', 'meeting-idle-stopped', 'info'],
    ['会議の終了処理に未完了があります。保存済みの範囲を履歴で確認できます。', 'meeting-finalization-incomplete', 'warning']
  ] as const)('preserves actionable storage/finalization semantics across every display language: %s', (raw, messageId, severity) => {
    const result = toPublicStatusNotice(raw, 123)!
    expect(result).toMatchObject({ messageId, severity })
    expect(JSON.stringify(result)).not.toContain('/private/')
    const english = operationalNoticeText(messageId, 'en')
    for (const language of UI_LANGUAGES) {
      const text = operationalNoticeText(result.messageId, language)
      expect(text).not.toContain('Some processing status could not be confirmed')
      if (language !== 'en') expect(text).not.toBe(english)
      if (messageId === 'meeting-storage-low') expect(text).toContain('500')
    }
  })

  it('maps known semantics to fixed copy without carrying a dynamic suffix', () => {
    const raw = '議事録を保存しました → /Users/taku/Confidential/meeting.md'
    const result = toPublicStatusNotice(raw, 456)
    expect(result).toMatchObject({ code: 'meeting', severity: 'success', messageId: 'minutes-saved' })
    expect(JSON.stringify(result)).not.toContain('/Users/')
  })
})
