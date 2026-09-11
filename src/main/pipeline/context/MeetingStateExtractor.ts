import type { Lang } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { buildContextDigest } from '@shared/contextDigest'
import { config } from '../../config'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../jsonOutput'
import { transcriptSourceKey, type ContextStore, type SourceSnapshot } from './ContextStore'
import { normalizeMeetingState, type MeetingState } from './meetingState'

const system = (lang: Lang): string => `あなたは会議の書記です。文字起こしから会議状態をJSONで更新してください。
fields:
- domain: 会議の分野(1行)
- people: name/affiliation/role。発言から根拠のある人物のみを含め、推測で作らない
- terms: この会議に特徴的な専門用語・固有名詞。一般語は入れない
- flow: ${LANG_LABEL[lang]}で電報体。決定事項と未解決論点を優先し、時系列の流れを2〜4文で
名前・用語は原語のままにしてください。previous_stateがあれば引き継ぎ、新情報で更新してください。`

/** S36-2: LiveMinutesと同じ背景tickで会議状態を更新するフェイルオープン抽出器。 */
export class MeetingStateExtractor {
  private previous: MeetingState | null
  private previousSource: SourceSnapshot
  private providerGeneration = 0
  private sequence = 0
  private publishedSequence = 0
  private fingerprint = ''
  private inFlight: { fingerprint: string; work: Promise<void> } | null = null
  private excludedBeforeCloudRecovery = new Set<string>()

  constructor(
    private llm: Llm,
    private store: ContextStore
  ) {
    this.previous = store.getMeetingState()
    this.previousSource = store.sourceSnapshot()
  }

  replaceLlm(llm: Llm): void {
    const movingFromLocalToCloud = this.llm.local && !llm.local
    this.llm = llm
    this.providerGeneration += 1
    this.fingerprint = ''
    this.inFlight = null
    if (movingFromLocalToCloud) {
      // A Boost recovery applies to new work. Do not turn the on-device state
      // or transcript already processed before recovery into an implicit cloud
      // backfill. Existing IDs stay excluded even if a late final mutates them.
      this.excludedBeforeCloudRecovery = new Set(
        this.store.finalSegments().map((segment) => segment.id)
      )
      this.previous = null
    }
  }

  update(myLang: Lang): Promise<void> {
    const source = this.store.sourceSnapshot()
    const segments = source.segments.filter(segment => !this.excludedBeforeCloudRecovery.has(segment.id))
    if (segments.length === 0) return Promise.resolve()
    const digest = buildContextDigest(segments, config.context.extractInputMaxTokens, 60)
    const fingerprint = JSON.stringify([source.generation, this.providerGeneration, myLang, segments.map(transcriptSourceKey), digest])
    if (fingerprint === this.fingerprint) return Promise.resolve()
    if (fingerprint === this.inFlight?.fingerprint) return this.inFlight.work
    if (!this.store.sourceIsCurrent(this.previousSource)) this.previous = null
    const providerGeneration = this.providerGeneration
    const work = this.extract(myLang, digest, source, providerGeneration, fingerprint, ++this.sequence)
    this.inFlight = { fingerprint, work }
    void work.finally(() => { if (this.inFlight?.work === work) this.inFlight = null })
    return work
  }

  private async extract(myLang: Lang, digest: string, source: SourceSnapshot,
    providerGeneration: number, fingerprint: string, sequence: number): Promise<void> {
    try {
      const messages = [
        { role: 'system' as const, content: system(myLang) },
        {
          role: 'user' as const,
          content: [
            this.previous && `<previous_state>\n${JSON.stringify(this.previous)}\n</previous_state>`,
            digest
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ]
      // LiveMinutesGeneratorと同じ呼び出し形(S30-15の同一レーン)。
      const response = await this.llm.client.chat.completions.create({
        model: this.llm.fastModel,
        // S30-10: 背景LLMは出力上限を必ず持つ。
        max_completion_tokens: 400,
        ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
        messages
      })
      const state = normalizeMeetingState(
        parseJsonLoose(response.choices[0]?.message?.content ?? '')
      )
      if (!state || sequence < this.publishedSequence || providerGeneration !== this.providerGeneration || !this.store.sourceIsCurrent(source)) return

      this.publishedSequence = sequence
      this.fingerprint = fingerprint
      this.previousSource = source
      this.previous = state
      this.store.setMeetingState(state)
    } catch {
      // CORE-6: 背景抽出の失敗で会議レーンを止めず、旧状態を維持する。
    }
  }
}
