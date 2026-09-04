import type { WhisperModelRecoveryPresentation } from '@shared/whisperModelStatus'

export function SttRecoveryBanner({
  presentation,
  onRetry
}: {
  readonly presentation: WhisperModelRecoveryPresentation
  readonly onRetry: () => void
}): React.JSX.Element | null {
  if (!presentation.message) return null
  if (!presentation.recovery) {
    const compactMessage = presentation.message.startsWith('音声認識の準備中')
      ? '音声準備中'
      : presentation.message.startsWith('Preparing speech recognition')
        ? 'Preparing speech recognition'
        : presentation.message.split(/[。.]/u, 1)[0]?.replace(/です$/u, '') ?? presentation.message
    return (
      <span className="msg" role="status" aria-label={presentation.message} title={presentation.message}>
        <span className="status-message-full">{presentation.message}</span>
        <span className="status-message-compact" aria-hidden="true">{compactMessage}</span>
      </span>
    )
  }
  return (
    <span
      className="stt-recovery"
      role="alert"
      data-reason={presentation.recovery.reason}
    >
      <span>{presentation.message}</span>
      <button type="button" className="secondary mini" onClick={onRetry}>
        {presentation.recovery.label}
      </button>
    </span>
  )
}
