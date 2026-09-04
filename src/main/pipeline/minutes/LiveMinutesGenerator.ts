import type { Lang, LiveMinutes, TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import type { ContextStore } from '../context/ContextStore'
import { config } from '../../config'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { MinutesFactExtractor } from './MinutesFactExtractor'
import {
  createEmptyMinutesFactLedger,
  mergeMinutesFactLedger,
  projectLiveMinutes,
  type MinutesFactLedger
} from './MinutesFactLedger'

interface CoveredSegment {
  fingerprint: string
  segment: TranscriptSegment
}

interface LiveMinutesGeneratorOptions {
  sourceChunkMaxTokens?: number
  sourceChunkMaxChars?: number
}

function coverSegment(segment: TranscriptSegment, displayLang: Lang): CoveredSegment {
  // lifecycle終端情報は内部観測専用でLLM入力へ混入させない。
  // fingerprintからも外し、描画へ影響しない確定だけで再抽出を起こさない。
  return {
    fingerprint: JSON.stringify([
      segment.id,
      segment.speaker,
      segment.text,
      displayLang,
      segment.translations?.[displayLang] ?? null,
      segment.startMs,
      segment.endMs ?? null
    ]),
    segment
  }
}

/**
 * S49: 確定segmentを唯一の事実正本にするリアルタイム議事録。
 * 新着segmentだけを独立抽出して根拠付き台帳へ追加し、生成済み議事録はLLM入力へ戻さない。
 * 表示粒度は台帳の純粋な投影なので、変更時に再推論しない。
 */
export class LiveMinutesGenerator {
  private ledger: MinutesFactLedger = createEmptyMinutesFactLedger()
  private coveredFingerprints: string[] = []
  private extractor: MinutesFactExtractor
  private readonly extractorOptions: Required<LiveMinutesGeneratorOptions>

  constructor(
    private llm: Llm,
    private readonly store: ContextStore,
    options: LiveMinutesGeneratorOptions = {}
  ) {
    this.extractorOptions = {
      sourceChunkMaxTokens: options.sourceChunkMaxTokens ?? config.liveMinutes.sourceChunkMaxTokens,
      sourceChunkMaxChars: options.sourceChunkMaxChars ?? Math.max(512, config.appleFm.maxPromptChars - 768)
    }
    this.extractor = new MinutesFactExtractor(llm, this.extractorOptions)
  }

  /** Swap providers without replaying transcript already covered by this meeting ledger. */
  replaceLlm(llm: Llm): void {
    this.llm = llm
    this.extractor = new MinutesFactExtractor(llm, this.extractorOptions)
  }

  async update(
    lang: Lang,
    detail: MinutesDetail = 'standard',
    options: { rebuild?: boolean } = {}
  ): Promise<LiveMinutes> {
    const finals = [...this.store.finalSegments()].sort(compareTranscriptSegments)
    const covered = finals.map((segment) => coverSegment(segment, lang))
    const prefixUnchanged =
      this.coveredFingerprints.length <= covered.length &&
      this.coveredFingerprints.every(
        (fingerprint, index) => fingerprint === covered[index]?.fingerprint
      )
    const rebuild = options.rebuild === true || !prefixUnchanged
    const source = rebuild
      ? covered.map((entry) => entry.segment)
      : covered.slice(this.coveredFingerprints.length).map((entry) => entry.segment)

    if (source.length === 0) return projectLiveMinutes(this.ledger, detail)

    // 全チャンクの抽出が成功するまでstateへcommitしない。途中失敗で半端なcoverageを作らない。
    const verified = await this.extractor.extract(source, lang, this.llm.fastModel)
    const base = rebuild ? createEmptyMinutesFactLedger() : this.ledger
    const nextLedger = mergeMinutesFactLedger(base, source, verified, lang)

    this.ledger = nextLedger
    this.coveredFingerprints = covered.map((entry) => entry.fingerprint)
    return projectLiveMinutes(nextLedger, detail)
  }
}
