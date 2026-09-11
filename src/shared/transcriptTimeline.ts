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

  const previous = segments[index]
  const updated = previous ? { ...previous, ...incoming } : incoming
  if (previous && sameTranscriptValue(previous, updated)) return segments
  const next = [...segments]
  if (index < 0) {
    // Most events append at the tail. Binary insertion also handles late finals.
    insertTranscript(next, updated)
  } else if (compareTranscriptSegments(previous, updated) === 0) {
    next[index] = updated
  } else {
    next.splice(index, 1)
    insertTranscript(next, updated)
  }
  return next
}

/**
 * S43-5: 録音の開始遷移(listening false→true)=新しい会議。前セッションの発言ログを
 * 持ち越さない。startMsはセッション相対(S19-3)なので、持ち越すとstartMsソート(S1-13)が
 * 旧セッションの行を新セッションの行間へ差し込む(実地: セッション跨ぎ割り込み表示)。
 * 停止中はログを保持する(停止後の読み返しは既存UX)。
 */
export function transcriptAfterListeningChange(
  segments: TranscriptSegment[],
  prevListening: boolean,
  nextListening: boolean
): TranscriptSegment[] {
  return !prevListening && nextListening ? [] : segments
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
  const index = segments.findIndex(segment => segment.id === update.segmentId)
  if (index < 0) return segments
  const segment = segments[index]
  return upsertTranscriptSegment(segments, {
    ...segment,
    translations: update.text ? { ...segment.translations, [update.lang]: update.text } : segment.translations,
    translationStates: { ...segment.translationStates, [update.lang]: update.state ?? (update.done ? 'done' : 'running') },
    translationOutcomes: update.outcome ? { ...segment.translationOutcomes, [update.lang]: update.outcome } : segment.translationOutcomes
  })
}

// IPC serializes objects, so equal translated/outcome values need not share references.
function sameTranscriptValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && sameTranscriptValue(a[key], b[key]))
}

function insertTranscript(segments: TranscriptSegment[], segment: TranscriptSegment): void {
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (compareTranscriptSegments(segments[middle], segment) <= 0) low = middle + 1
    else high = middle
  }
  segments.splice(low, 0, segment)
}
