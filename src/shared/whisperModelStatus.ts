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
    readonly label: 'モデル取得を再試行'
  } | null
}

export function whisperModelPresentation(
  state: WhisperModelDownloadState
): WhisperModelRecoveryPresentation {
  switch (state.kind) {
    case 'idle':
    case 'ready':
      return { message: null, recovery: null }
    case 'downloading':
      return {
        message: '音声認識の準備中です。録音は開始できます。',
        recovery: null
      }
    case 'failed':
      return {
        message: '音声認識モデルを自動取得できませんでした。録音は継続できます。',
        recovery: {
          reason: 'model_missing',
          action: 'download_model',
          label: 'モデル取得を再試行'
        }
      }
    default:
      return assertNeverWhisperModelState(state)
  }
}

function assertNeverWhisperModelState(value: never): never {
  throw new Error(`unknown_whisper_model_state:${String(value)}`)
}
