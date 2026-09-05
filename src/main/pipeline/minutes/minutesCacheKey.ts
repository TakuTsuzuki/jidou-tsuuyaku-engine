import { createHash } from 'node:crypto'
import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { MinutesDetail } from '@shared/minutesDetail'

export function minutesDocumentCacheKey(input: {
  schema: string
  model: string
  detail: MinutesDetail
  lang: Lang
  brief: MeetingBrief
  segments: readonly TranscriptSegment[]
}): string {
  return createHash('sha256').update(JSON.stringify({
    schema: input.schema,
    model: input.model,
    detail: input.detail,
    lang: input.lang,
    brief: input.brief,
    segments: input.segments.map((segment) => [
      segment.id, segment.speaker, segment.lang, segment.text, segment.startMs, segment.endMs ?? null
    ])
  })).digest('hex')
}
