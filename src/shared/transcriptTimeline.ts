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
      },
      translationOutcomes: update.outcome
        ? { ...segment.translationOutcomes, [update.lang]: update.outcome }
        : segment.translationOutcomes
    }
  })
}
