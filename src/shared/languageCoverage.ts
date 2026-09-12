/**
 * Measured provider coverage on macOS 26 (owner Mac, 2026-09-12). Canon and evidence:
 * root docs/audits/LANGUAGE-COVERAGE-2026-09-12.md, engine test-results/language-coverage/apple-coverage-2026-09-12.json.
 * Static facts for the pair route (S69) until T142 Packet 1 moves them into the generated language catalog.
 * Apple speech (9) ⊂ Apple translation (19) ⊂ Whisper = OpenAI (57).
 */
export const APPLE_SPEECH_LANGUAGES = ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans'] as const
export const APPLE_TRANSLATION_LANGUAGES = [
  'ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt-BR', 'ru', 'th', 'tr', 'uk', 'vi', 'zh-Hans'
] as const
export const LANGUAGE_COVERAGE_MEASURED_AT = '2026-09-12' as const

export function appleSpeechSupports(languageId: string): boolean {
  return (APPLE_SPEECH_LANGUAGES as readonly string[]).includes(languageId)
}
export function appleTranslationSupports(languageId: string): boolean {
  return (APPLE_TRANSLATION_LANGUAGES as readonly string[]).includes(languageId)
}
