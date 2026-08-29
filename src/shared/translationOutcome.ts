import type { Lang, TranslationTerminalOutcome } from './types'
import { LANG_LABEL } from './types'

export function translationOutcomeLabel(lang: Lang, outcome: TranslationTerminalOutcome): string {
  const label = LANG_LABEL[lang]
  return outcome.kind === 'translated'
    ? `${label}訳完了(${outcome.provider}, ${outcome.textBytes} bytes)`
    : `${label}訳失敗(${outcome.reason}, retryable=${outcome.retryable})`
}

export function translationOutcomeLabels(
  outcomes: Partial<Record<Lang, TranslationTerminalOutcome>> | undefined
): string[] {
  if (!outcomes) return []
  return (Object.entries(outcomes) as Array<[Lang, TranslationTerminalOutcome]>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([lang, outcome]) => translationOutcomeLabel(lang, outcome))
}
