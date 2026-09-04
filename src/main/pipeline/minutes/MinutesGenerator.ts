import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { MinutesFactExtractor } from './MinutesFactExtractor'
import {
  createEmptyMinutesFactLedger,
  mergeMinutesFactLedger,
  renderMinutesFactLedgerMarkdown
} from './MinutesFactLedger'
import { DetailedMinutesGenerator } from './DetailedMinutesGenerator'

/**
 * 保存用議事録。詳細はLiveと分離した根拠参照付きの編集パイプライン、
 * 簡潔/標準は検証済み台帳の決定的描画を使う。
 */
export class MinutesGenerator {
  constructor(private readonly llm: Llm) {}

  async generate(
    segments: TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang,
    detail: MinutesDetail = 'standard'
  ): Promise<string> {
    const source = [...segments].filter((segment) => segment.isFinal).sort(compareTranscriptSegments)
    if (detail === 'detailed') {
      return new DetailedMinutesGenerator(this.llm).generate(source, brief, lang)
    }
    const extractor = new MinutesFactExtractor(this.llm, { maxCompletionTokens: 1_200 })
    const verified = await extractor.extract(source, lang, this.llm.qualityModel)
    const ledger = mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, verified, lang)
    return renderMinutesFactLedgerMarkdown(ledger, detail)
  }
}
