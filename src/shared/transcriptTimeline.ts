import type { TranscriptSegment, TranslationUpdate } from './types'

/**
 * Transcript IPC is an at-least-once, out-of-order stream.  The renderer must
 * therefore reconcile by id and audio time instead of treating arrival order
 * as display order.
 */
export function upsertTranscriptSegment(
  segments: TranscriptSegment[],
  incoming: TranscriptSegment
): TranscriptSegment[] {
  const index = segments.findIndex((segment) => segment.id === incoming.id)
  if (index >= 0 && segments[index].isFinal && !incoming.isFinal) return segments

  const next = [...segments]
  if (index < 0) next.push(incoming)
  else next[index] = { ...next[index], ...incoming }

  return next.sort(compareTranscriptSegments)
}

export function compareTranscriptSegments(a: TranscriptSegment, b: TranscriptSegment): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs
  const aEnd = a.endMs ?? a.startMs
  const bEnd = b.endMs ?? b.startMs
  if (aEnd !== bEnd) return aEnd - bEnd
  return a.id.localeCompare(b.id)
}

export function applyTranslationUpdate(
  segments: TranscriptSegment[],
  update: TranslationUpdate
): TranscriptSegment[] {
  return segments.map((segment) => {
    if (segment.id !== update.segmentId) return segment
    const translations = update.text
      ? { ...segment.translations, [update.lang]: update.text }
      : segment.translations
    return {
      ...segment,
      translations,
      translationStates: {
        ...segment.translationStates,
        [update.lang]: update.state ?? (update.done ? 'done' : 'running')
      }
    }
  })
}
