import type { UiLanguage, UiLanguagePreference } from './types'

/** Display-language resolution only. Meeting language selection is a separate SSOT. */
export function resolveUiLanguage(
  preference: UiLanguagePreference,
  systemLanguage: string
): UiLanguage {
  if (preference === 'ja' || preference === 'en') return preference
  return systemLanguage.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

export function uiText(language: UiLanguage, japanese: string, english: string): string {
  return language === 'ja' ? japanese : english
}
