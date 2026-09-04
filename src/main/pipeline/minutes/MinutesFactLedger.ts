import type { Lang, LiveMinutes, TranscriptSegment } from '@shared/types'
import type { MinutesDetail } from '@shared/minutesDetail'
import { minutesTextsEquivalent } from '@shared/liveMinutes'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'

export const MINUTES_FACT_KINDS = ['point', 'decision', 'action', 'question'] as const
export type MinutesFactKind = (typeof MINUTES_FACT_KINDS)[number]

/**
 * LLMの文章を正本にしない議事録事実。
 * 表示文は必ずsourceSegmentIdが指す確定segmentの完全一致quoteから作る。
 */
export interface MinutesFact {
  kind: MinutesFactKind
  text: string
  speaker: string
  sourceSegmentId: string
  sourceQuote: string
  startMs: number
}

export interface MinutesFactLedger {
  facts: MinutesFact[]
  /** LLM出力件数ではなく、抽出入力として処理を終えたsegmentの順序付きID。 */
  coveredSegmentIds: string[]
}

export function createEmptyMinutesFactLedger(): MinutesFactLedger {
  return { facts: [], coveredSegmentIds: [] }
}

function isFactKind(value: unknown): value is MinutesFactKind {
  return typeof value === 'string' && (MINUTES_FACT_KINDS as readonly string[]).includes(value)
}

function exactSourceQuote(source: string, candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null
  const quote = candidate.trim()
  if (quote === '' || !source.includes(quote)) return null
  return quote
}

export function verifiedMinutesFactKind(candidate: MinutesFactKind, quote: string): MinutesFactKind {
  if (candidate === 'point') return candidate
  if (candidate === 'question') {
    return /[?？]\s*$|(?:ですか|ますか|でしょうか|だろうか|なのか|かどうか)[。.!！]?\s*$/iu.test(quote)
      ? candidate
      : 'point'
  }
  if (candidate === 'decision') {
    return /決定|合意|採用|確定|承認|これで進め|方針とする|ことにする|に決め|\bdecid(?:e|ed)|\bagreed?\b|\bapproved?\b|\badopted?\b/iu.test(quote)
      ? candidate
      : 'point'
  }
  return /担当|期限|までに|宿題|対応します|確認します|検討します|実施します|送ります|作成します|進めます|やります|\bwill\b|\bassigned\b|\bdue\b|follow[ -]?up|action item/iu.test(quote)
    ? candidate
    : 'point'
}

/**
 * モデル出力を候補として扱い、実在IDと原文の完全一致quoteを持つものだけを受理する。
 * 自由生成されたtext/speaker/owner/deadlineは表示へ使わない。
 */
export function validateMinutesFactCandidates(
  parsed: Record<string, unknown>,
  segments: TranscriptSegment[]
): MinutesFact[] {
  if (!Array.isArray(parsed.facts)) return []
  const sourceById = new Map(segments.map((segment) => [segment.id, segment]))
  const verified: MinutesFact[] = []

  for (const value of parsed.facts) {
    if (!value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    if (!isFactKind(record.kind) || typeof record.segmentId !== 'string') continue
    const source = sourceById.get(record.segmentId)
    if (!source || !source.isFinal) continue
    const quote = exactSourceQuote(source.text, record.quote)
    if (!quote) continue
    verified.push({
      kind: verifiedMinutesFactKind(record.kind, quote),
      text: quote,
      speaker: source.speaker,
      sourceSegmentId: source.id,
      sourceQuote: quote,
      startMs: source.startMs
    })
  }

  return deduplicateMinutesFacts(verified)
}

const FACT_KIND_SAFETY_ORDER: Record<MinutesFactKind, number> = {
  point: 0,
  question: 1,
  action: 2,
  decision: 3
}

function saferFact(existing: MinutesFact, candidate: MinutesFact): MinutesFact {
  const existingRank = FACT_KIND_SAFETY_ORDER[existing.kind]
  const candidateRank = FACT_KIND_SAFETY_ORDER[candidate.kind]
  if (candidateRank < existingRank) return candidate
  if (candidateRank > existingRank) return existing
  // 同じ意味なら情報量の多い原文を残す。同長なら新しい根拠を現在論点へ使えるよう残す。
  if (candidate.text.length > existing.text.length) return candidate
  if (candidate.text.length < existing.text.length) return existing
  return candidate.startMs >= existing.startMs ? candidate : existing
}

export function deduplicateMinutesFacts(facts: MinutesFact[]): MinutesFact[] {
  const unique: MinutesFact[] = []
  for (const fact of [...facts].sort((a, b) => a.startMs - b.startMs)) {
    const index = unique.findIndex((entry) => minutesTextsEquivalent(entry.text, fact.text))
    if (index < 0) unique.push(fact)
    else unique[index] = saferFact(unique[index], fact)
  }
  return unique.sort((a, b) => a.startMs - b.startMs)
}

function sourceFact(
  segment: TranscriptSegment,
  candidates: MinutesFact[],
  displayLang?: Lang
): MinutesFact | null {
  const sourceText = segment.text.trim()
  const translated = displayLang ? segment.translations?.[displayLang]?.trim() : ''
  const text = translated || sourceText
  if (text === '') return null
  const kind = candidates
    .filter((fact) => fact.sourceSegmentId === segment.id)
    .map((fact) => fact.kind)
    .sort((left, right) => FACT_KIND_SAFETY_ORDER[left] - FACT_KIND_SAFETY_ORDER[right])[0] ?? 'point'
  return {
    kind,
    text,
    speaker: segment.speaker,
    sourceSegmentId: segment.id,
    sourceQuote: sourceText,
    startMs: segment.startMs
  }
}

/**
 * 検証済み候補は分類だけに使い、台帳には確定segmentを一件ずつ原文のまま追加する。
 * モデルが一部だけ引用しても残りを捨てず、候補がなければpointへ縮退する。
 */
export function mergeMinutesFactLedger(
  previous: MinutesFactLedger,
  sourceSegments: TranscriptSegment[],
  verifiedFacts: MinutesFact[],
  displayLang?: Lang
): MinutesFactLedger {
  const ordered = [...sourceSegments].filter((segment) => segment.isFinal).sort(compareTranscriptSegments)
  const sourceFacts = ordered
    .map((segment) => sourceFact(segment, verifiedFacts, displayLang))
    .filter((fact): fact is MinutesFact => fact !== null)
  const coveredSegmentIds = [...previous.coveredSegmentIds]
  const covered = new Set(coveredSegmentIds)
  for (const segment of ordered) {
    if (covered.has(segment.id)) continue
    covered.add(segment.id)
    coveredSegmentIds.push(segment.id)
  }

  return {
    facts: deduplicateMinutesFacts([...previous.facts, ...sourceFacts]),
    coveredSegmentIds
  }
}

function detailLimit(detail: MinutesDetail): number {
  if (detail === 'concise') return 3
  if (detail === 'detailed') return 12
  return 6
}

function latest<T>(values: T[], limit: number): T[] {
  return values.slice(Math.max(0, values.length - limit))
}

/** Live表示は検証済み台帳の有界な投影であり、LLM生成物ではない。 */
export function projectLiveMinutes(
  ledger: MinutesFactLedger,
  detail: MinutesDetail
): LiveMinutes {
  const facts = deduplicateMinutesFacts(ledger.facts)
  const limit = detailLimit(detail)
  const current = facts.at(-1)
  // 一つの事実を複数sectionへ複製しない。直近事実は「いまの論点」だけに割り当てる。
  const sectionFacts = current
    ? facts.filter((fact) => fact !== current)
    : facts
  const points = latest(sectionFacts.filter((fact) => fact.kind === 'point'), limit)
  const decisions = latest(sectionFacts.filter((fact) => fact.kind === 'decision'), limit)
  const actions = latest(sectionFacts.filter((fact) => fact.kind === 'action'), limit)
  const questions = latest(sectionFacts.filter((fact) => fact.kind === 'question'), limit)

  return {
    detail,
    currentIssue: current?.text ?? '',
    ...(current ? { currentIssueSpeaker: current.speaker } : {}),
    // 自由生成の要約は原文根拠を機械検証できないため、Liveでは作らない。
    overview: '',
    points: points.map((fact) => ({ speaker: fact.speaker, text: fact.text })),
    decisions: decisions.map((fact) => ({ speaker: fact.speaker, text: fact.text })),
    actionItems: actions.map((fact) => ({ speaker: fact.speaker, text: fact.text })),
    openQuestions: questions.map((fact) => ({ speaker: fact.speaker, text: fact.text }))
  }
}

function markdownItems(items: string[], checkbox = false): string {
  if (items.length === 0) return 'なし'
  return items.map((item) => `${checkbox ? '- [ ]' : '-'} ${item}`).join('\n')
}

/** 保存用の詳細議事録は同じ台帳から作り、詳細では件数上限を設けない。 */
export function renderMinutesFactLedgerMarkdown(
  ledger: MinutesFactLedger,
  detail: MinutesDetail
): string {
  const facts = deduplicateMinutesFacts(ledger.facts)
  const limit = detail === 'detailed' ? Number.POSITIVE_INFINITY : detailLimit(detail)
  const select = (kind: MinutesFactKind): MinutesFact[] => {
    const matches = facts.filter((fact) => fact.kind === kind)
    return Number.isFinite(limit) ? latest(matches, limit) : matches
  }
  const overview = `${ledger.coveredSegmentIds.length}件の確定発言から、重複を除いた根拠付き項目${facts.length}件を記録。`

  return [
    '## 概要',
    overview,
    '## 主な論点',
    markdownItems(select('point').map((fact) => `${fact.speaker}: ${fact.text}`)),
    '## 決定事項',
    markdownItems(select('decision').map((fact) => `${fact.speaker}: ${fact.text}`)),
    '## アクションアイテム',
    markdownItems(select('action').map((fact) => `${fact.speaker}: ${fact.text}`), true),
    '## 未解決・次回への持ち越し',
    markdownItems(select('question').map((fact) => `${fact.speaker}: ${fact.text}`))
  ].join('\n\n')
}
