import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
export type WhisperModelFailureReason =
  | 'http_error'
  | 'download_interrupted'
  | 'checksum_mismatch'
  | 'io_error'

export type WhisperModelDownloadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'downloading'; readonly resumedBytes: number }
  | { readonly kind: 'ready' }
  | { readonly kind: 'failed'; readonly reason: WhisperModelFailureReason }

export interface WhisperModelRecoveryPresentation {
  readonly message: string | null
  readonly recovery: {
    readonly reason: 'model_missing'
    readonly action: 'download_model'
    readonly label: string
  } | null
}

export function whisperModelPresentation(
  state: WhisperModelDownloadState,
  context: { readonly meetingActive?: boolean; readonly language?: UiLanguage } = {}
): WhisperModelRecoveryPresentation {
  const t = uiText.bind(null, context.language ?? 'ja')
  switch (state.kind) {
    case 'idle':
    case 'ready':
      return { message: null, recovery: null }
    case 'downloading':
      return {
        message: context.meetingActive
          ? t('音声認識モデルを準備中です。会議は継続しています。文字起こしは準備完了後に始まります。', 'Preparing speech recognition. The meeting is continuing; transcription will begin when ready.')
          : t('音声認識モデルを準備中です。会議は開始できます。文字起こしは準備完了後に始まります。', 'Preparing speech recognition. You can start the meeting; transcription will begin when ready.'),
        recovery: null
      }
    case 'failed':
      return {
        message: context.meetingActive
          ? t('音声認識モデルを自動取得できませんでした。会議は継続していますが、文字起こしを開始できません。', 'Could not download speech recognition. The meeting is continuing, but transcription cannot start.')
          : t('音声認識モデルを自動取得できませんでした。会議は開始できますが、文字起こしは利用できません。', 'Could not download speech recognition. You can start the meeting, but transcription is unavailable.'),
        recovery: {
          reason: 'model_missing',
          action: 'download_model',
          label: t('モデル取得を再試行', 'Retry download')
        }
      }
    default:
      return assertNeverWhisperModelState(state)
  }
}

function assertNeverWhisperModelState(value: never): never {
  throw new Error(`unknown_whisper_model_state:${String(value)}`)
}
