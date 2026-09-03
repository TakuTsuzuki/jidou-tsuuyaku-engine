import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import {
  enqueueTranslationWork,
  takeNextTranslationWork,
  type TranslationWork,
  type TranslationWorkOrigin
} from '@shared/translationWorkQueue'

const work = (
  id: string,
  startMs: number,
  origin: TranslationWorkOrigin,
  sequence: number
): TranslationWork => ({
  segment: {
    id, speaker: 'S1', lang: 'en', text: id, isFinal: true, startMs
  } satisfies TranscriptSegment,
  track: 'remote',
  origin,
  threadGeneration: 1,
  languageRevision: 2,
  sequence,
  targets: ['ja']
})

describe('S11-2: 翻訳workの明示優先queue', () => {
  it('liveをbackfillより先に取り出す', () => {
    const pending = [work('new backfill', 20, 'backfill', 0), work('live', 30, 'live', 2)]
    expect(takeNextTranslationWork(pending).work?.segment.id).toBe('live')
  })

  it('backfillはstartMsのnewest-firstで取り出す', () => {
    const pending = [work('old', 0, 'backfill', 0), work('new', 20, 'backfill', 1)]
    expect(takeNextTranslationWork(pending).work?.segment.id).toBe('new')
  })

  it('同一lane・同一segmentの保留workを最新1件に畳み込む', () => {
    const old = work('same', 0, 'backfill', 0)
    const current = { ...work('same', 0, 'live', 1), languageRevision: 3 }
    expect(enqueueTranslationWork([old], current)).toEqual([current])
  })
})
