import { uiText } from './uiLanguage'
import type { AppOperationalNotice, AppSystemIssue, UiLanguage } from './types'

type LocalizedText = Readonly<{ ja: string; en: string }>

const OPERATIONAL_NOTICE_TEXT: Record<AppOperationalNotice['messageId'], LocalizedText> = {
  'simultaneous-started': { ja: '同時通訳を開始しました。AI訳音声を相手へ送ります。', en: 'Simultaneous interpretation started. Interpreted AI speech is being sent to the other participant.' },
  'simultaneous-stopped': { ja: '同時通訳を終了し、生声に戻しました。', en: 'Simultaneous interpretation stopped. Your natural voice is restored.' },
  'processing-local': { ja: '端末内処理に切り替えました。', en: 'Switched to on-device processing.' },
  'processing-boost': { ja: "クラウドに切り替えました。", en: "Cloud is now on." },
  'boost-login-required': { ja: "クラウドにはCommercialアカウントへのログインが必要です。", en: "Sign in to your Commercial account to use Cloud." },
  'allowance-exhausted': { ja: 'クラウド利用枠がありません。料金と利用状況を確認してください。', en: 'No cloud allowance remains. Review plans and usage.' },
  'allowance-recovered': { ja: 'クラウド利用枠が回復しました。', en: 'Cloud allowance is available again.' },
  'cloud-unavailable': { ja: 'クラウド処理を利用できません。会議は端末内処理で継続しています。', en: 'Cloud processing is unavailable. The meeting is continuing on-device.' },
  'meeting-storage-low': { ja: '保存先の空き容量が500MB未満です。会議は継続しています。不要な会議音声を削除してください。', en: 'Less than 500MB of storage remains. The meeting continues. Delete unneeded meeting audio.' },
  'meeting-log-create-failed': { ja: '会議ログを作成できないため、会議を開始できませんでした。空き容量と保存先の書き込み権限を確認し、もう一度お試しください。', en: 'The meeting could not start because its log could not be created. Check disk space and write permissions, then try again.' },
  'terminal-translation-incomplete': { ja: '終了時の一部翻訳を確定できず、未完了として保存しました。', en: 'Some translations could not finish before the meeting ended and were saved as incomplete.' },
  'meeting-idle-stopped': { ja: '無音が続いたため、入力を終了しました。', en: 'Audio capture ended after a period of silence.' },
  'meeting-finalization-incomplete': { ja: '会議の終了処理に未完了があります。保存済みの範囲を履歴で確認してください。', en: 'Some meeting processing did not finish. Review what was saved in History.' },
  'recording-write-failed': { ja: '録音の書き込みに失敗したため、この会議の録音を停止しました。文字起こしは継続します。', en: 'Audio recording stopped because the file could not be written. Transcription is continuing.' },
  'meeting-log-write-failed': { ja: '会議ログの書き込みに失敗しています。ディスク容量を確認してください。', en: 'The meeting log could not be written. Check available disk space.' },
  'recording-off-preparing': { ja: '音声認識の準備中です。録音はOFFです。必要な会議だけ明示的に開始してください。', en: 'Speech recognition is being prepared. Audio recording is off and starts only when you explicitly enable it.' },
  'meeting-audio-repairing': { ja: '会議音声の経路を自動修復しています。', en: 'Repairing the meeting-audio path automatically.' },
  'meeting-audio-missing': { ja: '会議音声が届いていません。会議アプリの出力と音声権限を確認してください。', en: 'Meeting audio is not arriving. Check the meeting app output and audio permissions.' },
  'meeting-audio-recovered': { ja: '会議音声が回復しました。', en: 'Meeting audio has recovered.' },
  'mic-audio-recovered': { ja: 'マイク音声が回復しました。', en: 'Microphone audio has recovered.' },
  'interpretation-route-recovered': { ja: '通訳モードを自動復帰しました（取込停止タイムアウト）。', en: 'Interpretation mode was restored automatically after an input-stop timeout.' },
  'interpretation-raw-mic': { ja: '会議アプリが実マイクを直接読んでいます。生声が相手に届く状態です。会議アプリのマイク設定を「システムと同一」にしてください。', en: 'A meeting app is reading your real microphone directly, so your own voice can reach the other side. Set the meeting app’s microphone to “Same as System”.' },
  'interpretation-vmic-unread': { ja: '会議アプリが仮想マイクを読んでいません。AI訳の音声は相手に届きません。会議に参加し、マイク設定を「システムと同一」にしてください。', en: 'The meeting app is not reading the virtual microphone, so interpreted audio does not reach the other side. Join the meeting and set its microphone to “Same as System”.' },
  'interpretation-route-failed': { ja: '通訳用の音声経路を準備できませんでした。AI音声は相手に届きません。マイク設定と仮想マイクを確認してください。', en: 'The interpretation audio route could not be prepared, so interpreted speech is not reaching the other party. Check the microphone settings and the virtual microphone.' },
  'vmic-lease-busy': { ja: '別の通訳プロセスが仮想マイクを使用中のため、通訳を開始できません。他の通訳アプリを終了してください。', en: 'Another interpreter process is using the virtual microphone, so interpretation cannot start. Quit the other interpreter app.' },
  'vmic-driver-outdated': { ja: '仮想マイクのドライバが古いため通訳を開始できません。音声セットアップから更新してください。', en: 'The virtual microphone driver is outdated, so interpretation cannot start. Update it from Audio Setup.' },
  'audio-input-issue': { ja: '音声入力に問題があります。デバイスと権限を確認してください。', en: 'There is a problem with audio input. Check the device and permissions.' },
  'stt-retrying': { ja: '音声認識を開始できません。会議は継続し、60秒ごとに自動で再試行を続けます。', en: 'Speech recognition could not start. The meeting continues while the app retries every 60 seconds.' },
  'stt-reconnecting': { ja: '音声認識を再接続しています。会議は継続しています。', en: 'Reconnecting speech recognition. The meeting is continuing.' },
  'stt-preparing': { ja: '音声認識を準備しています。会議は継続し、自動で再試行します。', en: 'Preparing speech recognition. The meeting continues while the app retries automatically.' },
  'stt-recovered': { ja: '音声認識が自動復帰しました。', en: 'Speech recognition recovered automatically.' },
  'minutes-saved': { ja: '議事録を保存しました。', en: 'Minutes saved.' },
  'meeting-updated': { ja: '会議データを更新しました。', en: 'Meeting data updated.' },
  'translation-checking': { ja: '翻訳・通訳の状態を確認しています。会議は継続しています。', en: 'Checking translation and interpretation. The meeting is continuing.' },
  'audio-journal-overflow': { ja: '復帰が長引いたため、音声の一部を文字起こしできませんでした。会議は継続しています。', en: 'Recovery took too long, so part of the audio could not be transcribed. The meeting is continuing.' },
  'simultaneous-input-lost': { ja: '同時通訳のマイク取り込みを再開できないため、同時通訳を停止しました。', en: 'Simultaneous interpretation stopped because microphone capture could not resume.' },
  'simultaneous-connection-lost': { ja: '同時通訳の接続を回復できないため、同時通訳を停止しました。', en: 'Simultaneous interpretation stopped because the connection could not be restored.' },
  'simultaneous-reconnecting': { ja: '同時通訳の接続が切れたため再接続しています。この間の発話は通訳されません。', en: 'The simultaneous interpretation connection dropped and is reconnecting. Speech during this time is not interpreted.' },
  'translation-failed-not-sent': { ja: '翻訳に失敗したため送話しませんでした。発言ログから翻訳を再試行できます。', en: 'Translation failed, so nothing was sent. You can retry the translation from the transcript.' },
  'system-check-failed': { ja: '一部の処理を確認できませんでした。設定から状態を確認してください。', en: 'Some processing status could not be confirmed. Check the status in Settings.' }
}

const SYSTEM_ISSUE_TEXT: Record<AppSystemIssue['messageId'], Readonly<{ summary: LocalizedText; detail: LocalizedText }>> = {
  'audio-output-check-failed': {
    summary: { ja: 'AI音声の出力を確認できません', en: 'Could not verify AI audio output' },
    detail: { ja: '文字起こし・翻訳・議事録は利用できます。同時通訳を使う前に音声セットアップを確認してください。', en: 'Transcription, translation, and minutes remain available. Check audio setup before using simultaneous interpretation.' }
  },
  'audio-output-conflict': {
    summary: { ja: '既存の音声機能と競合しています', en: 'An existing audio component conflicts with this setup' },
    detail: { ja: '安全のため自動更新を中止しました。文字起こしと議事録はそのまま利用できます。音声セットアップから状態を確認してください。', en: 'Automatic updating stopped for safety. Transcription and minutes remain available; review the status in Audio setup.' }
  },
  'audio-output-package-missing': {
    summary: { ja: 'AI音声の準備ファイルが見つかりません', en: 'AI audio setup files are missing' },
    detail: { ja: 'このアプリのインストールが不完全です。文字起こしと議事録は利用できます。販売元へお問い合わせください。', en: 'This app installation is incomplete. Transcription and minutes remain available; contact your distributor.' }
  },
  'audio-output-setup-pending': {
    summary: { ja: 'AI音声の準備はまだ完了していません', en: 'AI audio setup is not complete' },
    detail: { ja: '文字起こし・翻訳・議事録は利用できます。同時通訳を使う前に音声セットアップを完了してください。', en: 'Transcription, translation, and minutes remain available. Complete audio setup before using simultaneous interpretation.' }
  },
  'audio-output-setup-failed': {
    summary: { ja: 'AI音声を準備できませんでした', en: 'Could not prepare AI audio' },
    detail: { ja: '文字起こし・翻訳・議事録は利用できます。音声セットアップからもう一度お試しください。', en: 'Transcription, translation, and minutes remain available. Try again from Audio setup.' }
  }
}

export function operationalNoticeText(
  messageId: AppOperationalNotice['messageId'],
  language: UiLanguage
): string {
  const value = OPERATIONAL_NOTICE_TEXT[messageId]
  return uiText(language, value.ja, value.en)
}

export function systemIssueText(
  issue: AppSystemIssue,
  language: UiLanguage
): Readonly<{ summary: string; detail: string }> {
  const value = SYSTEM_ISSUE_TEXT[issue.messageId]
  return { summary: uiText(language, value.summary.ja, value.summary.en), detail: uiText(language, value.detail.ja, value.detail.en) }
}
