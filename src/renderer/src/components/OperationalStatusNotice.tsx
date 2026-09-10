import { uiText } from '@shared/uiLanguage'
import type { AppStatus, UiLanguage } from '@shared/types'
import { SttRecoveryBanner } from './SttRecoveryBanner'
import { whisperModelPresentation } from '@shared/whisperModelStatus'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { operationalNoticeText } from '@shared/uiMessages'

const TECHNICAL_DETAIL = /(?:command\s+failed|(?:^|\s)\/(?:Users|private|Applications|Library|Volumes|opt|usr)\/|\\Users\\|diagnostics?\s+ABI|\b(?:token|secret|api[_ -]?key)\b|(?:^|\s)(?:TypeError|Error):|(?:エラー|失敗)\s*:|\bat\s+\S+\s*\()/iu
const SAFE_TECHNICAL_FALLBACK = '一部の処理を確認できませんでした。設定から状態を確認してください。'
const SAFE_TECHNICAL_FALLBACK_EN = 'Some processing status could not be confirmed. Check the status in Settings.'

export function userFacingStatusMessage(message: string | undefined, language: UiLanguage = 'ja'): string | null {
  const normalized = message?.trim().replace(/^[⚠✓]\s*/u, '') ?? ''
  if (!normalized) return null
  // Untyped main-process strings are legacy Japanese operational text. Do not
  // leak them into English chrome; typed notices retain the exact semantics.
  if (language !== 'ja') return uiText(language, SAFE_TECHNICAL_FALLBACK, SAFE_TECHNICAL_FALLBACK_EN)
  if (normalized.length > 240 || TECHNICAL_DETAIL.test(normalized)) {
    return SAFE_TECHNICAL_FALLBACK
  }
  return normalized
}

export function OperationalStatusNotice({
  status,
  onRetryWhisperModel
}: {
  status: AppStatus | null
  onRetryWhisperModel: () => void
}): React.JSX.Element | null {
  const uiLanguage = useUiLanguage()
  const whisper = whisperModelPresentation(
    status?.whisperModelState ?? { kind: 'idle' },
    { meetingActive: status?.listening === true, language: uiLanguage.language }
  )
  if (whisper.message) {
    return (
      <div className="operational-status-notice is-actionable">
        <SttRecoveryBanner presentation={whisper} onRetry={onRetryWhisperModel} />
      </div>
    )
  }

  const typedNotice = status?.notice
  const message = typedNotice
    ? operationalNoticeText(typedNotice.messageId, uiLanguage.language)
    : userFacingStatusMessage(status?.message, uiLanguage.language)
  if (!message) return null
  // A typed issue owns only its matching technical fallback. Independent,
  // user-safe operational updates (for example cloud recovery) must remain
  // visible instead of being hidden globally by the presence of any issue.
  if (!typedNotice && status?.systemIssue &&
    (message === uiText(uiLanguage.language, SAFE_TECHNICAL_FALLBACK, SAFE_TECHNICAL_FALLBACK_EN))) return null
  return (
    <div
      className={`operational-status-notice${typedNotice ? ` is-${typedNotice.severity}` : ''}`}
      role={typedNotice?.severity === 'error' ? 'alert' : 'status'}
      aria-live={typedNotice?.severity === 'error' ? 'assertive' : 'polite'}
    >
      {message}
    </div>
  )
}
