import type { UiLanguage } from '@shared/types'
import { displaySpeakerLabel } from './speakerLabel'
import type { Lang, TranscriptSegment } from './types'

export const CAPTION_HISTORY_LIMIT = 100

export interface CaptionItem {
  id: string
  speakerLabel: string
  /** The viewer's language. This is the primary reading target. */
  primary: string
  primaryLanguage: Lang | null
  /** What the other participant actually said. Null avoids duplicate same-language rows. */
  original: string | null
  originalLanguage: Lang | null
  pending: boolean
  final: boolean
}

/**
 * S60-3: a deterministic, presentation-only projection. It never alters the
 * transcript source and deliberately excludes the `me` lane from caption history.
 */
export function captionItems(
  segments: readonly TranscriptSegment[],
  myLanguage: Lang,
  uiLanguage: UiLanguage = 'ja'
): CaptionItem[] {
  return segments
    .filter((segment) => segment.speaker !== 'me')
    .sort((left, right) => left.startMs - right.startMs || left.id.localeCompare(right.id))
    .slice(-CAPTION_HISTORY_LIMIT)
    .map((segment) => {
      const translated = segment.translations?.[myLanguage]?.trim() ?? ''
      const sameLanguage = segment.lang === myLanguage
      const hasTranslation = translated.length > 0 && translated !== segment.text.trim()
      return {
        id: segment.id,
        speakerLabel: displaySpeakerLabel(segment.speaker, uiLanguage),
        primary: hasTranslation ? translated : segment.text,
        primaryLanguage: hasTranslation ? myLanguage : segment.lang === 'auto' ? null : segment.lang,
        original: hasTranslation && !sameLanguage ? segment.text : null,
        originalLanguage: hasTranslation && !sameLanguage && segment.lang !== 'auto' ? segment.lang : null,
        pending: !segment.isFinal && !hasTranslation,
        final: segment.isFinal
      }
    })
}
