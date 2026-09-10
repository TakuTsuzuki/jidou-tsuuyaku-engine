import type { Lang, LiveMinutes } from '@shared/types'
import type { Llm } from '../llm'
import type { ContextStore } from '../context/ContextStore'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { DetailedMinutesGenerator, projectMinutesDocument, type DetailedMinutesDocument, type MinutesGenerationOptions, minutesModelIdentity } from './DetailedMinutesGenerator'

/** Whole-meeting topic summaries, derived only from source transcript chunks. */
export class LiveMinutesGenerator {
  private readonly generator: DetailedMinutesGenerator
  private fingerprint = ''
  private document: DetailedMinutesDocument | null = null
  private generatedAt = 0

  constructor(
    private llm: Llm,
    private readonly store: ContextStore,
    options: MinutesGenerationOptions = {}
  ) {
    this.generator = new DetailedMinutesGenerator(llm, options)
  }

  replaceLlm(llm: Llm): void {
    this.llm = llm
    this.generator.replaceLlm(llm)
  }

  async update(lang: Lang, detail: MinutesDetail = 'standard', options: { rebuild?: boolean } = {}): Promise<LiveMinutes> {
    const finals = [...this.store.finalSegments()].sort(compareTranscriptSegments)
    // Late translations and delivery outcomes cannot invalidate original-source summaries.
    const fingerprint = JSON.stringify([minutesModelIdentity(this.llm, this.llm.fastModel), lang, this.store.brief, finals.map((segment) =>
      [segment.id, segment.speaker, segment.text, segment.startMs])])
    if (!this.document || fingerprint !== this.fingerprint || options.rebuild) {
      const result = await this.generator.generateDocument(finals, this.store.brief, lang, {
        ...options, model: this.llm.fastModel
      })
      this.document = result.document
      this.generatedAt = Date.now()
      this.fingerprint = fingerprint
    }
    return { ...projectMinutesDocument(this.document, detail), generatedAt: this.generatedAt }
  }
}
