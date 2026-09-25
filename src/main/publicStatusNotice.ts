import type { AppOperationalNotice } from '@shared/types'

type NoticeWithoutTime = Omit<AppOperationalNotice, 'occurredAt'>

const notice = (
  code: AppOperationalNotice['code'],
  severity: AppOperationalNotice['severity'],
  messageId: AppOperationalNotice['messageId']
): NoticeWithoutTime => ({ code, severity, messageId })

/**
 * Positive-list boundary for renderer status. The raw input selects fixed
 * product copy only and is never interpolated into the returned DTO.
 */
export function toPublicStatusNotice(
  raw: string | undefined,
  occurredAt = Date.now()
): AppOperationalNotice | undefined {
  const value = raw?.trim() ?? ''
  if (!value) return undefined

  let mapped: NoticeWithoutTime
  // 監査 2026-09-24: 下の汎用分岐(マイク/通訳/翻訳)へ溶けて意味を失っていた通知を先に固定文へ写す
  if (value.includes('取りこぼしました')) {
    mapped = notice('audio', 'warning', 'audio-journal-overflow')
  } else if (value.includes('マイク取り込みを再開できない')) {
    mapped = notice('translation', 'warning', 'simultaneous-input-lost')
  } else if (value.includes('同時通訳の再接続に') && value.includes('失敗')) {
    mapped = notice('translation', 'warning', 'simultaneous-connection-lost')
  } else if (value.includes('同時通訳の接続が切れました')) {
    mapped = notice('translation', 'warning', 'simultaneous-reconnecting')
  } else if (value.includes('送話しませんでした')) {
    mapped = notice('translation', 'warning', 'translation-failed-not-sent')
  } else if (value === '無音が続いたため、入力を終了しました。') {
    mapped = notice('meeting', 'info', 'meeting-idle-stopped')
  } else if (value.includes('空き容量が500MB未満')) {
    mapped = notice('meeting', 'warning', 'meeting-storage-low')
  } else if (value.includes('録音ジャーナルを作成できません')) {
    mapped = notice('meeting', 'error', 'meeting-log-create-failed')
  } else if (value.includes('終了時の一部翻訳を確定できず')) {
    mapped = notice('translation', 'warning', 'terminal-translation-incomplete')
  } else if (value.includes('会議の終了処理に未完了')) {
    mapped = notice('meeting', 'warning', 'meeting-finalization-incomplete')
  } else if (value.includes('同時通訳ON')) {
    mapped = notice('translation', 'success', 'simultaneous-started')
  } else if (value.includes('同時通訳OFF')) {
    mapped = notice('translation', 'info', 'simultaneous-stopped')
  } else if (value.includes('端末内処理に切り替え')) {
    mapped = notice('processing', 'success', 'processing-local')
  } else if (value.includes("クラウドに切り替え")) {
    mapped = notice('processing', 'success', 'processing-boost')
  } else if (value.includes("クラウドにはCommercial")) {
    mapped = notice('cloud', 'warning', 'boost-login-required')
  } else if (value.includes('クラウド利用枠') && (value.includes('使い切') || value.includes('ありません'))) {
    mapped = notice('cloud', 'warning', 'allowance-exhausted')
  } else if (value.includes('クラウド利用枠') && value.includes('回復')) {
    mapped = notice('cloud', 'success', 'allowance-recovered')
  } else if (value.includes('クラウド') || value.includes('relay') || value.includes('OpenAI')) {
    mapped = notice('cloud', 'warning', 'cloud-unavailable')
  } else if (value.includes('録音の書き込みに失敗')) {
    mapped = notice('meeting', 'error', 'recording-write-failed')
  } else if (value.includes('会議ログの書き込みに失敗')) {
    mapped = notice('meeting', 'error', 'meeting-log-write-failed')
  } else if (value.includes('録音はOFFです')) {
    mapped = notice('meeting', 'info', 'recording-off-preparing')
  } else if (value.includes('会議音声') && value.includes('自動修復')) {
    mapped = notice('audio', 'warning', 'meeting-audio-repairing')
  } else if (value.includes('会議音声が届いていません')) {
    mapped = notice('audio', 'warning', 'meeting-audio-missing')
  } else if (value.includes('マイク音声が回復') || value.includes('会議音声が回復')) {
    mapped = notice('audio', 'success', value.includes('会議音声') ? 'meeting-audio-recovered' : 'mic-audio-recovered')
  } else if (value.includes('実マイクを直接読んで')) {
    // S6-14(v3)/AP-125: 汎用の「マイク」分岐へ溶けると「音声入力に問題があります」になり、生声の漏れが伝わらない
    mapped = notice('audio', 'error', 'interpretation-raw-mic')
  } else if (value.includes('仮想マイクを読んでいません')) {
    mapped = notice('audio', 'warning', 'interpretation-vmic-unread')
  } else if (value.includes('仮想マイクを使用中')) {
    // Route の理由は文字列で届く(speak.ts routeFaultMessage)。意味を落とさず固定文へ写す(Astra 事故調査 提案 3)
    mapped = notice('audio', 'warning', 'vmic-lease-busy')
  } else if (value.includes('仮想マイクのドライバが古い')) {
    mapped = notice('audio', 'warning', 'vmic-driver-outdated')
  } else if (value.startsWith('通訳モード:') || value.includes('通訳の音声経路')) {
    mapped = notice('audio', 'warning', 'interpretation-route-failed')
  } else if (value.includes('通訳モードを自動復帰')) {
    mapped = notice('audio', 'warning', 'interpretation-route-recovered')
  } else if (value.includes('マイク') || value.includes('会議音声') || value.includes('音声タップ')) {
    mapped = notice('audio', 'warning', 'audio-input-issue')
  } else if (value.includes('自動で再試行を続けます')) {
    mapped = notice('audio', 'warning', 'stt-retrying')
  } else if (value.includes('音声認識の準備中')) {
    mapped = notice('audio', 'info', 'stt-preparing')
  } else if (value.includes('自動復帰しました')) {
    mapped = notice('audio', 'success', 'stt-recovered')
  } else if (value.includes('STT') || value.includes('音声認識')) {
    mapped = notice('audio', 'warning', 'stt-reconnecting')
  } else if (value.includes('議事録を保存')) {
    mapped = notice('meeting', 'success', 'minutes-saved')
  } else if (value.includes('議事録') || value.includes('スレッド')) {
    mapped = notice('meeting', 'info', 'meeting-updated')
  } else if (value.includes('言語') || value.includes('翻訳') || value.includes('通訳')) {
    mapped = notice('translation', 'warning', 'translation-checking')
  } else {
    mapped = notice('system', 'warning', 'system-check-failed')
  }
  return { ...mapped, occurredAt }
}
