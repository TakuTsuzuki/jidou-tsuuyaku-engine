import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { MinutesFactExtractor } from './MinutesFactExtractor'
import { MinutesFactLedger } from './MinutesFactLedger'

/** S60: 原文全体から根拠付きfact台帳を作り、表示上限と独立した確定Markdownを生成する。 */
export class MinutesGenerator {
  constructor(private readonly llm: Llm) {}

  async generate(
    segments: TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang,
    detail: MinutesDetail = 'standard'
  ): Promise<string> {
    const finals = segments.filter((segment) => segment.isFinal).sort(compareTranscriptSegments)
    const extractor = new MinutesFactExtractor(this.llm, {
      model: this.llm.minutesModel ?? this.llm.qualityModel
    })
    const ledger = new MinutesFactLedger()
    await extractor.extractInto(ledger, finals, brief, lang)
    return ledger.toMarkdown(detail)
  }
}
