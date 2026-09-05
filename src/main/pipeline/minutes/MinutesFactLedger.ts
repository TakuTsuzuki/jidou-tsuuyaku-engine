import { createHash } from 'node:crypto'
import type { LiveMinutes, TranscriptSegment } from '@shared/types'
import {
  minutesDetailMaxItems,
  minutesDocumentMaxItems,
  type MinutesDetail
} from '@shared/minutesDetail'
import { displaySpeakerLabel } from '@shared/speakerLabel'

export type MinutesFactKind = 'issue' | 'point' | 'decision' | 'action' | 'question'

export interface MinutesEvidence {
  segmentId: string
  quote: string
  speaker: string
  startMs: number
}

export interface MinutesFact {
  id: string
  kind: MinutesFactKind
  topic: string
  text: string
  speaker: string
  owner: string
  due: string
  importance: 1 | 2 | 3
  evidence: MinutesEvidence[]
  sourceStartMs: number
}

export type MinutesFactClosureState = 'resolved' | 'completed' | 'retracted' | 'superseded'

export interface MinutesFactClosure {
  factId: string
  state: MinutesFactClosureState
  evidence: MinutesEvidence[]
}

export interface MinutesFactBatch {
  facts: MinutesFact[]
  closures: MinutesFactClosure[]
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function boundedString(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return [...value.trim()].slice(0, max).join('')
}

function canonical(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

function characterBigrams(value: string): Set<string> {
  const normalized = canonical(value)
  if (normalized.length < 2) return new Set(normalized ? [normalized] : [])
  return new Set(Array.from({ length: normalized.length - 1 }, (_, index) => normalized.slice(index, index + 2)))
}

function lexicalOverlap(text: string, queryBigrams: ReadonlySet<string>): number {
  if (queryBigrams.size === 0) return 0
  let matched = 0
  for (const gram of characterBigrams(text)) if (queryBigrams.has(gram)) matched += 1
  return matched
}

function sameCoverage(value: unknown, segments: readonly TranscriptSegment[]): boolean {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) return false
  if (value.length !== segments.length) return false
  return value.every((id, index) => id === segments[index]?.id)
}

function stableFactId(fact: Omit<MinutesFact, 'id'>): string {
  return createHash('sha256')
    .update(JSON.stringify([
      fact.kind,
      canonical(fact.text),
      canonical(fact.speaker),
      canonical(fact.owner),
      fact.evidence.map((evidence) => [evidence.segmentId, canonical(evidence.quote)])
    ]))
    .digest('hex')
    .slice(0, 20)
}

function validateEvidence(
  value: unknown,
  segmentsById: ReadonlyMap<string, TranscriptSegment>
): MinutesEvidence[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: MinutesEvidence[] = []
  for (const candidate of value) {
    const record = recordOf(candidate)
    if (!record) continue
    const segmentId = boundedString(record.segmentId, 500)
    const quote = boundedString(record.quote, 500)
    const segment = segmentsById.get(segmentId)
    const quoteKey = canonical(quote)
    if (!segment || quoteKey.length < 4 || !canonical(segment.text).includes(quoteKey)) continue
    const key = `${segmentId}\u0000${quoteKey}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ segmentId, quote, speaker: segment.speaker, startMs: segment.startMs })
  }
  return result
}

/**
 * S60-2: LLMのschema出力を信用せず、chunkのcoverage・segment ID・原文引用・話者を
 * runtimeで検証する。fact単位の不正は捨て、coverage不一致だけはchunk全体を失敗させる。
 */
export function validateMinutesExtraction(
  parsed: Record<string, unknown>,
  segments: readonly TranscriptSegment[]
): MinutesFact[] {
  return validateMinutesExtractionBatch(parsed, segments, new Set()).facts
}

export function validateMinutesExtractionBatch(
  parsed: Record<string, unknown>,
  segments: readonly TranscriptSegment[],
  activeFactIds: ReadonlySet<string>
): MinutesFactBatch {
  if (!sameCoverage(parsed.coveredSegmentIds, segments)) {
    throw new Error('minutes extraction coverage mismatch')
  }
  const segmentsById = new Map(segments.map((segment) => [segment.id, segment]))
  const allowedSpeakers = new Set(segments.map((segment) => segment.speaker))
  const allowedKinds = new Set<MinutesFactKind>(['issue', 'point', 'decision', 'action', 'question'])
  const result: MinutesFact[] = []

  for (const candidate of Array.isArray(parsed.facts) ? parsed.facts : []) {
    const record = recordOf(candidate)
    if (!record || typeof record.kind !== 'string' || !allowedKinds.has(record.kind as MinutesFactKind)) continue
    const kind = record.kind as MinutesFactKind
    const text = boundedString(record.text, 1_000)
    const topic = boundedString(record.topic, 200)
    const speaker = boundedString(record.speaker, 200)
    const owner = boundedString(record.owner, 200)
    const due = boundedString(record.due, 200)
    const evidence = validateEvidence(record.evidence, segmentsById)
    if (!text || evidence.length === 0) continue
    if (speaker && !allowedSpeakers.has(speaker)) continue
    if ((kind === 'point' || kind === 'issue') && !speaker) continue
    const importance: 1 | 2 | 3 = record.importance === 1 || record.importance === 3
      ? record.importance
      : 2
    const factWithoutId: Omit<MinutesFact, 'id'> = {
      kind,
      topic: topic || text,
      text,
      speaker,
      owner,
      due,
      importance,
      evidence,
      sourceStartMs: Math.min(...evidence.map((item) => item.startMs))
    }
    result.push({ ...factWithoutId, id: stableFactId(factWithoutId) })
  }
  const allowedStates = new Set<MinutesFactClosureState>([
    'resolved', 'completed', 'retracted', 'superseded'
  ])
  const closures: MinutesFactClosure[] = []
  const closedIds = new Set<string>()
  for (const candidate of Array.isArray(parsed.closures) ? parsed.closures : []) {
    const record = recordOf(candidate)
    if (!record) continue
    const factId = boundedString(record.factId, 100)
    const state = boundedString(record.state, 20) as MinutesFactClosureState
    const evidence = validateEvidence(record.evidence, segmentsById)
    if (!activeFactIds.has(factId) || !allowedStates.has(state) || evidence.length === 0) continue
    if (closedIds.has(factId)) continue
    closedIds.add(factId)
    closures.push({ factId, state, evidence })
  }
  return { facts: result, closures }
}

function factKey(fact: MinutesFact): string {
  return [fact.kind, canonical(fact.text), canonical(fact.speaker), canonical(fact.owner)].join('\u0000')
}

function mergeEvidence(left: readonly MinutesEvidence[], right: readonly MinutesEvidence[]): MinutesEvidence[] {
  const byKey = new Map<string, MinutesEvidence>()
  for (const evidence of [...left, ...right]) {
    byKey.set(`${evidence.segmentId}\u0000${canonical(evidence.quote)}`, evidence)
  }
  return [...byKey.values()].sort((a, b) => a.startMs - b.startMs)
}

function factText(fact: MinutesFact): string {
  if (fact.kind === 'action') {
    const owner = fact.owner ? `${fact.owner}: ` : ''
    const due = fact.due ? `（期限: ${fact.due}）` : ''
    return `${owner}${fact.text}${due}`
  }
  return fact.text
}

function evidenceLabel(fact: MinutesFact): string {
  const first = fact.evidence[0]
  const total = Math.max(0, Math.floor(first.startMs / 1_000))
  const hours = Math.floor(total / 3_600)
  const minutes = Math.floor((total % 3_600) / 60)
  const seconds = total % 60
  const time = hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  const quote = first.quote.replace(/\s+/gu, ' ').trim()
  return `${time} ${displaySpeakerLabel(first.speaker)}「${quote}」`
}

function ranked(facts: readonly MinutesFact[], kind: MinutesFactKind, limit: number): MinutesFact[] {
  return facts
    .filter((fact) => fact.kind === kind)
    .sort((a, b) => b.importance - a.importance || a.sourceStartMs - b.sourceStartMs || a.id.localeCompare(b.id))
    .slice(0, limit)
}

/** S60-3: unboundedな検証済みfact集合。boundedなのは表示へのprojectionだけ。 */
export class MinutesFactLedger {
  private facts: MinutesFact[] = []
  private readonly factsById = new Map<string, MinutesFact>()
  private readonly registerOrder: string[] = []
  private readonly registerBigramIndex = new Map<string, string[]>()
  private states = new Map<string, {
    state: 'active' | MinutesFactClosureState
    evidence: MinutesEvidence[]
  }>()

  reset(): void {
    this.facts = []
    this.factsById.clear()
    this.registerOrder.length = 0
    this.registerBigramIndex.clear()
    this.states.clear()
  }

  private indexRegisterFact(fact: MinutesFact): void {
    if (fact.kind !== 'decision' && fact.kind !== 'action' && fact.kind !== 'question') return
    this.registerOrder.push(fact.id)
    for (const gram of characterBigrams(`${fact.topic}\n${fact.text}`)) {
      const bucket = this.registerBigramIndex.get(gram) ?? []
      bucket.push(fact.id)
      // Common words must not turn retrieval back into a full-ledger scan.
      if (bucket.length > 64) bucket.splice(0, bucket.length - 64)
      this.registerBigramIndex.set(gram, bucket)
    }
  }

  append(incoming: readonly MinutesFact[]): void {
    const indexByKey = new Map(this.facts.map((fact, index) => [factKey(fact), index]))
    for (const fact of incoming) {
      const key = factKey(fact)
      const existingIndex = indexByKey.get(key)
      if (existingIndex === undefined) {
        indexByKey.set(key, this.facts.length)
        const stored = { ...fact, evidence: [...fact.evidence] }
        this.facts.push(stored)
        this.factsById.set(stored.id, stored)
        this.indexRegisterFact(stored)
        this.states.set(fact.id, { state: 'active', evidence: [] })
      } else {
        const existing = this.facts[existingIndex]
        const merged = {
          ...existing,
          importance: Math.max(existing.importance, fact.importance) as 1 | 2 | 3,
          evidence: mergeEvidence(existing.evidence, fact.evidence)
        }
        this.facts[existingIndex] = merged
        this.factsById.set(existing.id, merged)
        // The same assertion can be explicitly made again after an earlier close.
        this.states.set(existing.id, { state: 'active', evidence: [] })
      }
    }
  }

  apply(batch: MinutesFactBatch): void {
    this.append(batch.facts)
    for (const closure of batch.closures) {
      const current = this.states.get(closure.factId)
      if (!current || current.state !== 'active') continue
      this.states.set(closure.factId, {
        state: closure.state,
        evidence: mergeEvidence(current.evidence, closure.evidence)
      })
    }
  }

  activeFactRegister(options: {
    query?: string
    maxChars?: number
  } = {}): Array<{ id: string; kind: 'decision' | 'action' | 'question'; text: string }> {
    const queryBigrams = characterBigrams(options.query ?? '')
    const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY
    const isActiveRegisterFact = (
      fact: MinutesFact | undefined
    ): fact is MinutesFact & { kind: 'decision' | 'action' | 'question' } => Boolean(
      fact
      && (fact.kind === 'decision' || fact.kind === 'action' || fact.kind === 'question')
      && this.states.get(fact.id)?.state === 'active'
    )
    const source = options.query === undefined && options.maxChars === undefined
      ? this.facts
      : (() => {
          const ids = new Set<string>()
          for (const gram of queryBigrams) {
            for (const id of this.registerBigramIndex.get(gram) ?? []) ids.add(id)
          }
          for (const id of this.registerOrder.slice(-128)) ids.add(id)
          return [...ids].map((id) => this.factsById.get(id)).filter(isActiveRegisterFact)
        })()
    const candidates = source
      .filter(isActiveRegisterFact)
      .sort((left, right) =>
        lexicalOverlap(right.text, queryBigrams) - lexicalOverlap(left.text, queryBigrams)
        || right.sourceStartMs - left.sourceStartMs
        || left.id.localeCompare(right.id)
      )
      .map((fact) => ({ id: fact.id, kind: fact.kind, text: fact.text }))
    const selected: typeof candidates = []
    let usedChars = 0
    for (const candidate of candidates) {
      const chars = JSON.stringify(candidate).length + 1
      if (usedChars + chars > maxChars) continue
      selected.push(candidate)
      usedChars += chars
    }
    return selected
  }

  factState(id: string): 'active' | MinutesFactClosureState | undefined {
    return this.states.get(id)?.state
  }

  allFacts(): MinutesFact[] {
    return this.facts.map((fact) => ({ ...fact, evidence: [...fact.evidence] }))
  }

  toLiveMinutes(detail: MinutesDetail): LiveMinutes {
    const visible = this.facts.filter((fact) => this.states.get(fact.id)?.state === 'active')
    const limit = minutesDetailMaxItems(detail)
    const issues = ranked(visible, 'issue', Number.POSITIVE_INFINITY)
      .sort((a, b) => b.sourceStartMs - a.sourceStartMs)
    const points = ranked(visible, 'point', limit)
    const overviewTopics = [...new Set(
      visible
        .filter((fact) => fact.kind !== 'issue')
        .sort((a, b) => b.importance - a.importance || a.sourceStartMs - b.sourceStartMs)
        .map((fact) => fact.topic)
        .filter(Boolean)
    )].slice(0, detail === 'concise' ? 3 : detail === 'standard' ? 6 : 12)
    return {
      detail,
      currentIssue: issues[0]?.text ?? points.at(-1)?.topic ?? '',
      overview: overviewTopics.length > 0 ? `主な議題: ${overviewTopics.join('、')}` : '',
      points: points.map((fact) => ({ speaker: fact.speaker, text: fact.text })),
      decisions: ranked(visible, 'decision', limit).map(factText),
      actionItems: ranked(visible, 'action', limit).map(factText),
      openQuestions: ranked(visible, 'question', limit).map(factText)
    }
  }

  toMarkdown(detail: MinutesDetail): string {
    const visible = this.facts.filter((fact) => this.states.get(fact.id)?.state === 'active')
    const limit = minutesDocumentMaxItems(detail)
    const points = ranked(visible, 'point', limit)
    const decisions = ranked(visible, 'decision', limit)
    const actions = ranked(visible, 'action', limit)
    const questions = ranked(visible, 'question', limit)
    const topics = [...new Set(
      [...points, ...decisions, ...actions, ...questions].map((fact) => fact.topic).filter(Boolean)
    )]
    const suffix = (fact: MinutesFact): string => detail === 'detailed'
      ? `（根拠: ${evidenceLabel(fact)}）`
      : ''
    const lines = [
      '## 概要',
      topics.length > 0 ? `主な議題: ${topics.join('、')}` : 'なし',
      '',
      '## 主な論点',
      ...(points.length > 0
        ? points.map((fact) => `- ${displaySpeakerLabel(fact.speaker)}: ${factText(fact)}${suffix(fact)}`)
        : ['- なし']),
      '',
      '## 決定事項',
      ...(decisions.length > 0 ? decisions.map((fact) => `- ${factText(fact)}${suffix(fact)}`) : ['- なし']),
      '',
      '## アクションアイテム',
      ...(actions.length > 0 ? actions.map((fact) => `- [ ] ${factText(fact)}${suffix(fact)}`) : ['- なし'])
    ]
    if (questions.length > 0) {
      lines.push('', '## 未解決・次回への持ち越し', ...questions.map((fact) => `- ${factText(fact)}${suffix(fact)}`))
    }
    return lines.join('\n').trim()
  }
}
