import type { TranslationFailureReason } from './translationRetry'
import {
  DEFAULT_TRANSCRIPT_DISPLAY,
  type Lang,
  type ListenLang,
  type TranscriptDisplayFormat,
  type TranscriptDisplayPreferences,
  type TranscriptSegment,
  type TranscriptSpeakerFilter
} from './types'

export interface ViewLine {
  lang: Lang | 'unknown'
  text: string | null
  isOriginal: boolean
  provisional?: boolean
  /** S66-2: present only when the translation job for this language ended in `failed`. */
  failure?: { reason: TranslationFailureReason; retryable: boolean }
}

export interface ViewLangs {
  meetingLang: ListenLang
  myLang: Lang
}

export function isNearBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  threshold = 40
): boolean {
  if (scrollHeight <= clientHeight) return true
  return scrollHeight - scrollTop - clientHeight <= threshold
}

const knownLang = (language: TranscriptSegment['lang']): Lang | undefined =>
  language === 'auto' ? undefined : language

const originalLine = (segment: TranscriptSegment): ViewLine => ({
  lang: knownLang(segment.lang) ?? 'unknown',
  text: segment.text,
  isOriginal: true
})

const slot = (segment: TranscriptSegment, language: Lang): ViewLine | null => {
  if (segment.lang === language) return { lang: language, text: segment.text, isOriginal: true }
  const translated = segment.translations?.[language]
  const state = segment.translationStates?.[language]
  if (translated !== undefined) {
    return state !== undefined && state !== 'done'
      ? { lang: language, text: translated, isOriginal: false, provisional: true }
      : { lang: language, text: translated, isOriginal: false }
  }
  if (state === 'queued' || state === 'running') return { lang: language, text: null, isOriginal: false }
  if (state === 'failed') {
    const outcome = segment.translationOutcomes?.[language]
    const failure = outcome?.kind === 'failed'
      ? { reason: outcome.reason, retryable: outcome.retryable }
      : { reason: 'adapter-failed' as const, retryable: true }
    return { lang: language, text: null, isOriginal: false, failure }
  }
  return null
}

const resolveMeetingLang = (
  segment: TranscriptSegment,
  meetingLang: ListenLang
): Lang | undefined => {
  if (meetingLang !== 'auto') return meetingLang
  if (segment.speaker === 'me') return 'en'
  return knownLang(segment.lang)
}

export function normalizeTranscriptDisplay(value: unknown): TranscriptDisplayPreferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...DEFAULT_TRANSCRIPT_DISPLAY }
  }
  const record = value as Record<string, unknown>
  const format = record.format === 'translated_with_original' || record.format === 'original'
    ? record.format
    : DEFAULT_TRANSCRIPT_DISPLAY.format
  const speakers = record.speakers === 'both' || record.speakers === 'remote' || record.speakers === 'me'
    ? record.speakers
    : DEFAULT_TRANSCRIPT_DISPLAY.speakers
  return { format, speakers }
}

export function filterTranscriptSegments(
  segments: readonly TranscriptSegment[],
  speakers: TranscriptSpeakerFilter
): TranscriptSegment[] {
  if (speakers === 'both') return [...segments]
  return segments.filter((segment) =>
    speakers === 'me' ? segment.speaker === 'me' : segment.speaker !== 'me'
  )
}

function translationDisplayLang(segment: TranscriptSegment, langs: ViewLangs): Lang | undefined {
  return segment.speaker === 'me' ? resolveMeetingLang(segment, langs.meetingLang) : langs.myLang
}

export function transcriptLines(
  segment: TranscriptSegment,
  format: TranscriptDisplayFormat,
  langs: ViewLangs
): ViewLine[] {
  const original = originalLine(segment)
  if (format === 'original') return [original]

  const target = translationDisplayLang(segment, langs)
  if (!target || target === segment.lang) return [original]
  const translated = slot(segment, target)
  if (!translated) return [original]
  if (!segment.isFinal && translated.text === null) return [original]
  return [translated, original]
}
