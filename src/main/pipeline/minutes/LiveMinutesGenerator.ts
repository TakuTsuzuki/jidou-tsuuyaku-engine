import type { Lang, LiveMinutes } from '@shared/types'
import type { Llm } from '../llm'
import { transcriptSourceKey, type ContextStore } from '../context/ContextStore'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { DetailedMinutesGenerator, projectMinutesDocument, type DetailedMinutesDocument, type MinutesGenerationOptions, minutesModelIdentity } from './DetailedMinutesGenerator'

/** Whole-meeting topic summaries, derived only from source transcript chunks. */
export class LiveMinutesGenerator {
  private readonly generator: DetailedMinutesGenerator
  private fingerprint = ''
  private document: DetailedMinutesDocument | null = null
  private generatedAt = 0
  private providerGeneration = 0

  constructor(
    private llm: Llm,
    private readonly store: ContextStore,
    options: MinutesGenerationOptions = {}
  ) {
    this.generator = new DetailedMinutesGenerator(llm, options)
  }

  replaceLlm(llm: Llm): void {
    this.providerGeneration += 1
    this.llm = llm
    this.generator.replaceLlm(llm)
  }

  async update(lang: Lang, detail: MinutesDetail = 'standard', options: { rebuild?: boolean } = {}): Promise<LiveMinutes> {
    const source = this.store.sourceSnapshot()
    const providerGeneration = this.providerGeneration
    const brief = structuredClone(this.store.brief)
    const finals = [...source.segments].sort(compareTranscriptSegments)
    // Late translations and delivery outcomes cannot invalidate original-source summaries.
    const fingerprint = JSON.stringify([minutesModelIdentity(this.llm, this.llm.fastModel), lang, brief, finals.map(transcriptSourceKey)])
    if (!this.document || fingerprint !== this.fingerprint || options.rebuild) {
      const result = await this.generator.generateDocument(finals, brief, lang, {
        ...options, model: this.llm.fastModel
      })
      if (!this.store.sourceIsCurrent(source) || providerGeneration !== this.providerGeneration ||
        JSON.stringify(brief) !== JSON.stringify(this.store.brief)) throw new Error('minutes source changed')
      this.document = result.document
      this.generatedAt = Date.now()
      this.fingerprint = fingerprint
    }
    return { ...projectMinutesDocument(this.document, detail), generatedAt: this.generatedAt }
  }
}
