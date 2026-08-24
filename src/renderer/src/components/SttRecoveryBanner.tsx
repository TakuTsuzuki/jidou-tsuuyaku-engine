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
    return <span className="msg" role="status">{presentation.message}</span>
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
