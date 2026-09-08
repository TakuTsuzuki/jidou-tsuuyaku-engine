import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import type { MinutesDetail } from '@shared/minutesDetail'
import { DetailedMinutesGenerator, type MinutesGenerationOptions } from './DetailedMinutesGenerator'

/** Live and every export mode share the same source-based summary and language checks. */
export class MinutesGenerator {
  private readonly generator: DetailedMinutesGenerator

  constructor(llm: Llm, options: MinutesGenerationOptions = {}) {
    this.generator = new DetailedMinutesGenerator(llm, options)
  }

  async generate(
    segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang,
    detail: MinutesDetail = 'standard'
  ): Promise<string> {
    return this.generator.generate(segments, brief, lang, detail)
  }
}
