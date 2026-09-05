import type { Lang, LiveMinutes, TranscriptSegment } from '@shared/types'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import type { Llm } from '../llm'
import type { ContextStore } from '../context/ContextStore'
import { config } from '../../config'
import { MinutesFactExtractor } from './MinutesFactExtractor'
import { MinutesFactLedger } from './MinutesFactLedger'

interface CoveredSegment {
  fingerprint: string
  segment: TranscriptSegment
}

interface LiveMinutesGeneratorOptions {
  sourceChunkMaxTokens?: number
  promptMaxChars?: number
}

function coverSegment(segment: TranscriptSegment): CoveredSegment {
  // lifecycle終端情報は内部観測専用。本文・話者・時刻が同じなら再抽出しない。
  return {
    fingerprint: JSON.stringify([
      segment.id, segment.speaker, segment.text, segment.startMs, segment.endMs ?? null
    ]),
    segment
  }
}

/**
 * S49/S60: 原文segmentから根拠付きfact台帳を増分構築し、右パネルへbounded投影する。
 * 粒度変更は投影だけを変え、原文抽出や不可逆なsummary再圧縮を行わない。
 */
export class LiveMinutesGenerator {
  private readonly ledger = new MinutesFactLedger()
  private coveredFingerprints: string[] = []
  private readonly options: LiveMinutesGeneratorOptions

  constructor(
    private readonly llm: Llm,
    private readonly store: ContextStore,
    options: LiveMinutesGeneratorOptions = {}
  ) {
    this.options = options
  }

  async update(
    lang: Lang,
    detail: MinutesDetail = 'standard',
    options: { rebuild?: boolean } = {}
  ): Promise<LiveMinutes> {
    const finals = [...this.store.finalSegments()].sort(compareTranscriptSegments)
    const covered = finals.map(coverSegment)
    const prefixUnchanged =
      this.coveredFingerprints.length <= covered.length &&
      this.coveredFingerprints.every((fingerprint, index) => fingerprint === covered[index]?.fingerprint)
    const rebuild = options.rebuild === true || !prefixUnchanged
    if (rebuild) {
      this.ledger.reset()
      this.coveredFingerprints = []
    }
    const source = rebuild ? covered : covered.slice(this.coveredFingerprints.length)
    if (source.length > 0) {
      const extractor = new MinutesFactExtractor(this.llm, {
        sourceChunkMaxTokens: this.options.sourceChunkMaxTokens ?? config.liveMinutes.sourceChunkMaxTokens,
        promptMaxChars: this.options.promptMaxChars
      })
      await extractor.extractInto(
        this.ledger,
        source.map((item) => item.segment),
        this.store.brief,
        lang
      )
      this.coveredFingerprints = covered.map((item) => item.fingerprint)
    }
    return this.ledger.toLiveMinutes(detail)
  }
}
