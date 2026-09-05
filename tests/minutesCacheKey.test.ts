import { describe, expect, it } from 'vitest'
import { minutesDocumentCacheKey } from '../src/main/pipeline/minutes/minutesCacheKey'
import type { TranscriptSegment } from '../src/shared/types'

const segment: TranscriptSegment = {
  id: 's1', speaker: 'S1', lang: 'ja', text: '予算を承認する', isFinal: true, startMs: 0
}
const base = {
  schema: 'minutes-facts-v1', model: 'gpt-5.6-terra', detail: 'detailed' as const,
  lang: 'ja' as const, brief: { agenda: '', participants: '', myRole: '', glossary: [] },
  segments: [segment]
}

describe('S60 minutes document cache identity', () => {
  it('完全に同じ生成条件だけ同じkeyになる', () => {
    expect(minutesDocumentCacheKey(base)).toBe(minutesDocumentCacheKey({ ...base }))
  })

  it.each([
    { model: 'gpt-5.6-luna' },
    { schema: 'minutes-facts-v2' },
    { detail: 'standard' as const },
    { segments: [{ ...segment, text: '予算は否決した' }] }
  ])('生成に影響する変更%oでkeyを分ける', (change) => {
    expect(minutesDocumentCacheKey({ ...base, ...change })).not.toBe(minutesDocumentCacheKey(base))
  })
})
