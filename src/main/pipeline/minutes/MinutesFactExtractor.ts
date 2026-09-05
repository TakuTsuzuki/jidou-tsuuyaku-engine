import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import { estimateTokens } from '../profile/tokens'
import { config } from '../../config'
import {
  MinutesFactLedger,
  validateMinutesExtractionBatch,
  type MinutesFact,
  type MinutesFactBatch
} from './MinutesFactLedger'

export interface MinutesFactExtractorOptions {
  sourceChunkMaxTokens?: number
  promptMaxChars?: number
  model?: string
}

const FACT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['coveredSegmentIds', 'facts', 'closures'],
  properties: {
    coveredSegmentIds: { type: 'array', items: { type: 'string' } },
    facts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'topic', 'text', 'speaker', 'owner', 'due', 'importance', 'evidence'],
        properties: {
          kind: { type: 'string', enum: ['issue', 'point', 'decision', 'action', 'question'] },
          topic: { type: 'string' },
          text: { type: 'string' },
          speaker: { type: 'string' },
          owner: { type: 'string' },
          due: { type: 'string' },
          importance: { type: 'integer', enum: [1, 2, 3] },
          evidence: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['segmentId', 'quote'],
              properties: {
                segmentId: { type: 'string' },
                quote: { type: 'string' }
              }
            }
          }
        }
      }
    },
    closures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['factId', 'state', 'evidence'],
        properties: {
          factId: { type: 'string' },
          state: { type: 'string', enum: ['resolved', 'completed', 'retracted', 'superseded'] },
          evidence: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['segmentId', 'quote'],
              properties: {
                segmentId: { type: 'string' },
                quote: { type: 'string' }
              }
            }
          }
        }
      }
    }
  }
} as const

export const MINUTES_FACT_RESPONSE_FORMAT = {
  type: 'json_schema' as const,
  json_schema: {
    name: 'minutes_fact_extraction',
    strict: true,
    schema: FACT_SCHEMA
  }
}

function systemPrompt(lang: Lang): string {
  return `あなたは会議記録の事実抽出器です。入力chunkだけを読み、${LANG_LABEL[lang]}でJSONを返してください。
- coveredSegmentIdsへ入力segmentIdを順番どおり一度ずつ転記する
- factはissue(現在の論点)、point(主張・背景・対立点)、decision(明示的に確定)、action(参加者が明示的に引受/依頼)、question(未解決・保留)の原子的な1事実
- 各factは最低1つのevidenceを持ち、segmentIdは入力の実在ID、quoteはそのsegment本文から短く正確に原文引用する
- speakerは入力に実在するラベルだけ。point/issueでは必須、他は不要なら空文字
- actionのowner/dueは明示されたときだけ書き、一般論・助言・願望・例示をactionへ昇格しない
- 修辞疑問、講演の問いかけ、同じchunk内で回答済みの質問をquestionへ入れない
- active_registerに対し、新しい発言が明示的に回答/完了/撤回/置換した場合だけclosuresへfactIdと新しい発言の根拠を書く。推測で閉じない
- 同じ事実を言い換えて複数作らない。件数枠を埋めず、重要な事実を省略する固定上限も設けない
- importanceは3=意思決定/具体作業/会議目的の核心、2=主要背景、1=補足
- 入力にない事実を補わない。出力は指定schemaだけにする`
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function renderBrief(brief: MeetingBrief): string {
  return [
    brief.agenda && `議題: ${brief.agenda}`,
    brief.participants && `参加者: ${brief.participants}`,
    brief.myRole && `記録者の立場: ${brief.myRole}`,
    ...brief.glossary.map((entry) => `用語: ${entry.term} = ${entry.translation}`)
  ].filter(Boolean).join('\n').slice(0, 800)
}

function renderSegment(segment: TranscriptSegment): string {
  return JSON.stringify({
    segmentId: segment.id,
    time: formatTime(segment.startMs),
    speaker: segment.speaker,
    text: segment.text
  })
}

function userPrompt(
  segments: readonly TranscriptSegment[],
  brief: MeetingBrief,
  activeFacts: ReturnType<MinutesFactLedger['activeFactRegister']>
): string {
  const briefText = renderBrief(brief)
  return [
    briefText && `<brief>\n${briefText}\n</brief>`,
    activeFacts.length > 0 && `<active_register>\n${activeFacts.map((fact) => JSON.stringify(fact)).join('\n')}\n</active_register>`,
    `<transcript_segments chronological="true">\n${segments.map(renderSegment).join('\n')}\n</transcript_segments>`
  ].filter(Boolean).join('\n\n')
}

/** S60-1: segmentを一度だけ線形に配る。累積summaryや過去chunkは再投入しない。 */
export class MinutesFactExtractor {
  private readonly maxTokens: number
  private readonly maxChars: number
  private readonly model: string

  constructor(private readonly llm: Llm, options: MinutesFactExtractorOptions = {}) {
    this.maxTokens = options.sourceChunkMaxTokens ?? config.minutes.sourceChunkMaxTokens
    this.maxChars = options.promptMaxChars ?? llm.promptMaxChars ?? Number.POSITIVE_INFINITY
    this.model = options.model ?? llm.minutesModel ?? llm.qualityModel
  }

  async extract(
    segments: readonly TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang
  ): Promise<MinutesFact[]> {
    const ledger = new MinutesFactLedger()
    await this.extractInto(ledger, segments, brief, lang)
    return ledger.allFacts()
  }

  async extractInto(
    ledger: MinutesFactLedger,
    segments: readonly TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang
  ): Promise<void> {
    let cursor = 0
    while (cursor < segments.length) {
      const chunk: TranscriptSegment[] = []
      const activeRegisterMaxChars = Number.isFinite(this.maxChars)
        ? Math.min(config.minutes.activeRegisterMaxChars, Math.floor(this.maxChars / 3))
        : config.minutes.activeRegisterMaxChars
      const sourcePromptMaxChars = Number.isFinite(this.maxChars)
        ? Math.max(1, this.maxChars - activeRegisterMaxChars - 120)
        : this.maxChars
      while (cursor + chunk.length < segments.length) {
        const candidate = [...chunk, segments[cursor + chunk.length]]
        const prompt = userPrompt(candidate, brief, [])
        const overTokens = estimateTokens(candidate.map(renderSegment).join('\n')) > this.maxTokens
        const overChars = prompt.length > sourcePromptMaxChars
        if ((overTokens || overChars) && chunk.length > 0) break
        if (overTokens || overChars) throw new Error('1発言が議事録LLMの入力上限を超えています')
        chunk.push(segments[cursor + chunk.length])
      }
      // 全active stateの再投入は長時間会議でO(n²)かつlocal上限超過になる。
      // current chunkと字面が近い項目を優先し、残りは新しい順に固定budgetへ収める。
      const activeFacts = ledger.activeFactRegister({
        query: chunk.map((segment) => segment.text).join('\n'),
        maxChars: activeRegisterMaxChars
      })
      ledger.apply(await this.extractChunk(chunk, brief, lang, activeFacts))
      cursor += chunk.length
    }
  }

  private async extractChunk(
    segments: readonly TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang,
    activeFacts: ReturnType<MinutesFactLedger['activeFactRegister']>
  ): Promise<MinutesFactBatch> {
    let lastError: unknown
    // schema逸脱・coverage欠落だけ1回再試行する。通常呼出し原価は増やさない。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.llm.client.chat.completions.create({
          model: this.model,
          max_completion_tokens: config.minutes.extractionMaxCompletionTokens,
          ...(this.llm.local ? {} : { response_format: MINUTES_FACT_RESPONSE_FORMAT }),
          messages: [
            { role: 'system', content: systemPrompt(lang) },
            { role: 'user', content: userPrompt(segments, brief, activeFacts) }
          ]
        })
        const parsed = parseJsonLoose(response.choices[0]?.message?.content ?? '')
        return validateMinutesExtractionBatch(
          parsed,
          segments,
          new Set(activeFacts.map((fact) => fact.id))
        )
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('議事録の事実抽出に失敗しました')
  }
}
