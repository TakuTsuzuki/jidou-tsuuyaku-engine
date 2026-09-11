import { applyTranslationUpdate, upsertTranscriptSegment } from '@shared/transcriptTimeline'
import type { TranscriptSegment, TranslationUpdate } from '@shared/types'

/** One window's transcript projection. Only the transcript surface subscribes to text. */
export class TranscriptState {
  private segments: TranscriptSegment[] = []
  private readonly listeners = new Set<() => void>()
  getSnapshot = (): TranscriptSegment[] => this.segments
  hasFinal = (): boolean => this.segments.some(segment => segment.isFinal)
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  upsert(segment: TranscriptSegment): void {
    this.replace(upsertTranscriptSegment(this.segments, segment))
  }
  translate(update: TranslationUpdate): void {
    this.replace(applyTranslationUpdate(this.segments, update))
  }
  remove(id: string): void {
    if (this.segments.some(segment => segment.id === id)) {
      this.replace(this.segments.filter(segment => segment.id !== id))
    }
  }
  reset(): void { if (this.segments.length) this.replace([]) }
  private replace(next: TranscriptSegment[]): void {
    if (next === this.segments) return
    this.segments = next
    for (const listener of this.listeners) listener()
  }
}
