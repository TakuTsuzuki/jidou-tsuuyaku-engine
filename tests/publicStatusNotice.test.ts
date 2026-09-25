import { describe, expect, it } from 'vitest'
import type { UiLanguage } from '../src/shared/types'
import { UI_LANGUAGES, UI_MESSAGES } from '../src/shared/uiLanguage'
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
    ['会議の終了処理に未完了があります。保存済みの範囲を履歴で確認できます。', 'meeting-finalization-incomplete', 'warning'],
    // AP-103 follow-up(Astra 提案 3): Route の失敗理由を汎用「確認しています」に溶かさない
    ['通訳モード: 別の通訳プロセスが仮想マイクを使用中のため、通訳を開始できません。(AI音声は相手に届きません)', 'vmic-lease-busy', 'warning'],
    ['通訳モード: 仮想マイクのドライバが古いため通訳を開始できません。更新してください。(AI音声は相手に届きません)', 'vmic-driver-outdated', 'warning'],
    ['通訳モード: 既定入力の切替が時間内に確認できませんでした(AI音声は相手に届きません)', 'interpretation-route-failed', 'warning'],
    ['⚠ 通訳の音声経路: 既定入力が他のアプリ(Bluetooth通話・マイクテスト等)に奪われました', 'interpretation-route-failed', 'warning'],
    // 監査 2026-09-24: 汎用の「マイク/翻訳/確認できません」へ溶けて意味を失っていた通知
    ['⚠ 復帰が長引いたため約12秒分の音声を取りこぼしました', 'audio-journal-overflow', 'warning'],
    ['⚠ 同時通訳のマイク取り込みを再開できないため、同時通訳を停止しました(いまは生声が相手に届いています)', 'simultaneous-input-lost', 'warning'],
    ['同時通訳の再接続に3回連続で失敗しました: socket hang up', 'simultaneous-connection-lost', 'warning'],
    ['同時通訳の接続が切れました。再接続しています(この間の発話は通訳されません)', 'simultaneous-reconnecting', 'warning'],
    ['翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます', 'translation-failed-not-sent', 'warning'],
    // S6-14(v3)/AP-125: 経路の警告が汎用の「音声入力に問題があります」へ化けていた
    ['⚠️ 会議アプリが実マイクを直接読んでいます。生声が相手に届く状態です。会議アプリのマイク設定を「システムと同一(Same as System)」にしてください', 'interpretation-raw-mic', 'error'],
    ['⚠️ 会議アプリが仮想マイクを読んでいません。マイク設定を「システムと同一(Same as System)」にしてください(AI音声が相手に届きません)', 'interpretation-vmic-unread', 'warning']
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


describe('Astra V5: 喪失理由の全UI言語は復元成功を含めない', () => {
  it.each(['ja', 'en', ...Object.keys(UI_MESSAGES)] as UiLanguage[])('%s: 入力/接続喪失の停止理由だけを伝える', (language) => {
    for (const id of ['simultaneous-input-lost', 'simultaneous-connection-lost'] as const) {
      const text = operationalNoticeText(id, language)
      expect(text).not.toMatch(/生声|natural voice|原声|본인 목소리|voz natural|voix naturelle|natürliche Stimme|voz natural|असली आवाज़|suara asli|giọng thật|صوتك الطبيعي/i)
      expect(text.length).toBeGreaterThan(10)
      if (language !== 'en') expect(text).not.toBe(operationalNoticeText(id, 'en'))
    }
  })
})
