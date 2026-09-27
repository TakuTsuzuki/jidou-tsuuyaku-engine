/**
 * S4-7(AP-128): 逐次通訳を「始められるか」と、始められない理由の表示。
 * 発話アシストと本体の発話ドックは、この 1 関数から同じ結論を導く(画面ごとに判定を持たない)。
 *
 * - blocked: 押す前に分かる拒否(main が公開する consecutiveGuard)。待機中だけボタンを無効にし、理由を常時出す。
 *   録音中・送出中は無効にしない(無効にすると確定・中断の操作を奪う)
 * - 押した後の拒否・開始失敗(terminal `not_started`)は、理由を出す。main は理由の前提が変わると結果を消す
 * - 「通訳できませんでした。もう一度お話しください」は収録後の失敗(terminal `failed`)だけの文で、ここでは扱わない
 */
import type { SpeakState, UiLanguage } from './types'
import {
  translationGuardText,
  type TranslationFeatureAvailability,
  type TranslationGuardAction
} from './translationGuard'
import { uiText } from './uiLanguage'

export interface ConsecutiveStartNotice {
  readonly text: string
  /** 利用者が次に取れる操作。select_other_language は相手言語の選択をその場に出す */
  readonly action: TranslationGuardAction | null
  /** true = 押した結果として断った(alert)。false = 押す前からの常時の注記(note) */
  readonly pressed: boolean
}

export interface ConsecutiveStartView {
  readonly blocked: boolean
  /** 開始準備中(まだ収録していない。この間に話しても拾わない) */
  readonly preparing: boolean
  readonly notice: ConsecutiveStartNotice | null
}

export function consecutiveStartView(input: {
  readonly state: SpeakState | null
  readonly guard: TranslationFeatureAvailability | undefined
  readonly language: UiLanguage
  /** 会議(Listen)が動いているか。理由文の「録音と文字起こしは継続します」を付けるかに使う */
  readonly meetingActive: boolean
}): ConsecutiveStartView {
  const { state, guard, language, meetingActive } = input
  const idle = state?.phase === 'idle' ? state : null
  if (!idle) return { blocked: false, preparing: false, notice: null }
  const preparing = idle.preparing === true
  if (guard && !guard.available && guard.retryable !== true) {
    return {
      blocked: true,
      preparing,
      notice: { text: translationGuardText(guard.reason, language, { meetingActive }), action: guard.action, pressed: false }
    }
  }
  const terminal = idle.terminal
  if (preparing || terminal?.kind !== 'not_started') return { blocked: false, preparing, notice: null }
  return {
    blocked: false,
    preparing,
    notice: terminal.guard
      ? {
          text: translationGuardText(terminal.guard.reason, language, { meetingActive }),
          action: terminal.guard.action,
          pressed: true
        }
      : {
          text: uiText(language, '逐次通訳を開始できませんでした。もう一度お試しください。', 'Could not start consecutive interpretation. Please try again.'),
          action: 'retry',
          pressed: true
        }
  }
}
