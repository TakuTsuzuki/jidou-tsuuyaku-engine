import type { Lang, TranscriptSegment } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { config } from '../../config'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import { estimateTokens } from '../profile/tokens'
import {
  validateMinutesFactCandidates,
  type MinutesFact
} from './MinutesFactLedger'

interface SourceFragment {
  segmentId: string
  speaker: string
  lang: TranscriptSegment['lang']
  startMs: number
  text: string
}

interface SourceChunk {
  prompt: string
  fragments: SourceFragment[]
}

export interface MinutesFactExtractorOptions {
  sourceChunkMaxTokens?: number
  sourceChunkMaxChars?: number
  maxCompletionTokens?: number
}

const extractionSystem = (lang: Lang): string => `あなたは会議原文から根拠付き事実だけを抜き出す抽出器です。
${LANG_LABEL[lang]}の次のJSONだけを返してください:
{"facts":[{"kind":"point|decision|action|question","segmentId":"入力のID","quote":"入力textから連続して完全一致する引用"}]}
- 要約文、言い換え、概要、previous stateを作らない
- quoteは入力textを一字も変えずにコピーする
- 決定、担当作業、未解決質問と明示できない内容はpointにする
- 同じ内容を複数kindまたは複数回出さない
- 入力にないID、人物、期限、結論を補わない`

function renderFragments(fragments: SourceFragment[]): string {
  return `<segments>${JSON.stringify(fragments)}</segments>`
}

function fitsPrompt(prompt: string, maxTokens: number, maxChars: number): boolean {
  return prompt.length <= maxChars && estimateTokens(prompt) <= maxTokens
}

function fragmentSegment(
  segment: TranscriptSegment,
  maxTokens: number,
  maxChars: number
): SourceFragment[] {
  const base = {
    segmentId: segment.id,
    speaker: segment.speaker,
    lang: segment.lang,
    startMs: segment.startMs
  }
  const chars = Array.from(segment.text)
  if (fitsPrompt(renderFragments([{ ...base, text: segment.text }]), maxTokens, maxChars)) {
    return [{ ...base, text: segment.text }]
  }

  const fragments: SourceFragment[] = []
  let offset = 0
  while (offset < chars.length) {
    let low = 1
    let high = chars.length - offset
    let accepted = 0
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const text = chars.slice(offset, offset + middle).join('')
      if (fitsPrompt(renderFragments([{ ...base, text }]), maxTokens, maxChars)) {
        accepted = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    if (accepted === 0) throw new Error('minutes source metadata exceeds prompt limit')
    fragments.push({ ...base, text: chars.slice(offset, offset + accepted).join('') })
    offset += accepted
  }
  return fragments
}

function chunkMinutesSource(
  segments: TranscriptSegment[],
  maxTokens: number,
  maxChars: number
): SourceChunk[] {
  const chunks: SourceChunk[] = []
  let current: SourceFragment[] = []
  const fragments = segments.flatMap((segment) => fragmentSegment(segment, maxTokens, maxChars))

  for (const fragment of fragments) {
    const candidate = [...current, fragment]
    const rendered = renderFragments(candidate)
    if (current.length > 0 && (rendered.length > maxChars || estimateTokens(rendered) > maxTokens)) {
      chunks.push({ prompt: renderFragments(current), fragments: current })
      current = [fragment]
    } else {
      current = candidate
    }
  }
  if (current.length > 0) chunks.push({ prompt: renderFragments(current), fragments: current })
  for (const chunk of chunks) {
    if (chunk.prompt.length > maxChars) throw new Error('minutes prompt exceeds configured limit')
  }
  return chunks
}

function fragmentSources(fragments: SourceFragment[]): TranscriptSegment[] {
  return fragments.map((fragment) => ({
    id: fragment.segmentId,
    speaker: fragment.speaker,
    lang: fragment.lang,
    text: fragment.text,
    isFinal: true,
    startMs: fragment.startMs
  }))
}

export class MinutesFactExtractor {
  private readonly sourceChunkMaxTokens: number
  private readonly sourceChunkMaxChars: number
  private readonly maxCompletionTokens: number

  constructor(
    private readonly llm: Llm,
    options: MinutesFactExtractorOptions = {}
  ) {
    this.sourceChunkMaxTokens = options.sourceChunkMaxTokens ?? config.liveMinutes.sourceChunkMaxTokens
    this.sourceChunkMaxChars = options.sourceChunkMaxChars ?? Math.max(512, config.appleFm.maxPromptChars - 768)
    this.maxCompletionTokens = options.maxCompletionTokens ?? 1_200
  }

  async extract(
    segments: TranscriptSegment[],
    lang: Lang,
    model: string
  ): Promise<MinutesFact[]> {
    const chunks = chunkMinutesSource(
      segments,
      this.sourceChunkMaxTokens,
      this.sourceChunkMaxChars
    )
    const facts: MinutesFact[] = []
    for (const chunk of chunks) {
      const response = await this.llm.client.chat.completions.create({
        model,
        max_completion_tokens: this.maxCompletionTokens,
        ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
        messages: [
          { role: 'system', content: extractionSystem(lang) },
          { role: 'user', content: chunk.prompt }
        ]
      })
      facts.push(...validateMinutesFactCandidates(
        parseJsonLoose(response.choices[0]?.message?.content ?? ''),
        fragmentSources(chunk.fragments)
      ))
    }
    return facts
  }
}
