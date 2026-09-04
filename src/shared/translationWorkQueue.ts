import type { Lang, TranscriptSegment } from './types'

export type TranslationTrack = 'remote' | 'me'
export type TranslationWorkOrigin = 'live' | 'backfill'

/** A translation request is bound to one meeting generation and language revision. */
export interface TranslationWork {
  segment: TranscriptSegment
  track: TranslationTrack
  origin: TranslationWorkOrigin
  threadGeneration: number
  languageRevision: number
  sequence: number
  targets: Lang[]
}

const sameWork = (left: TranslationWork, right: TranslationWork): boolean =>
  left.track === right.track && left.segment.id === right.segment.id

export function enqueueTranslationWork(
  pending: readonly TranslationWork[],
  work: TranslationWork
): TranslationWork[] {
  return [...pending.filter((candidate) => !sameWork(candidate, work)), work]
}

const comesBefore = (left: TranslationWork, right: TranslationWork): boolean => {
  if (left.origin !== right.origin) return left.origin === 'live'
  if (left.origin === 'live') return left.sequence < right.sequence
  if (left.segment.startMs !== right.segment.startMs) return left.segment.startMs > right.segment.startMs
  return left.sequence < right.sequence
}

/** Live speech wins over backfill; backfill itself is newest-first. */
export function takeNextTranslationWork(
  pending: readonly TranslationWork[]
): { work: TranslationWork | null; pending: TranslationWork[] } {
  if (pending.length === 0) return { work: null, pending: [] }
  let selected = 0
  for (let index = 1; index < pending.length; index++) {
    if (comesBefore(pending[index], pending[selected])) selected = index
  }
  return {
    work: pending[selected],
    pending: pending.filter((_, index) => index !== selected)
  }
}
