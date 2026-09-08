import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import type { MinutesDetail } from '@shared/minutesDetail'
import { DetailedMinutesGenerator } from './DetailedMinutesGenerator'

/** Live and every export mode share the same source-based summary and language checks. */
export class MinutesGenerator {
  constructor(private readonly llm: Llm) {}

  async generate(
    segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang,
    detail: MinutesDetail = 'standard'
  ): Promise<string> {
    return new DetailedMinutesGenerator(this.llm).generate(segments, brief, lang, detail)
  }
}
