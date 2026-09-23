import { isBackchannel } from './turns'
import { markdownViolations } from './invariants'

/**
 * 詳細議事録の品質指標(MINUTES-REBUILD §4.2)。保存された Markdown を正解議事録と突き合わせる。
 * 旧出力(v1)も同じ物差しで測れるよう、構造化データではなく Markdown の sources コメントから読む。
 * 本文は返さない(数値と ID だけ)。
 */

export interface GoldItem { id: string; evidenceSec: number[] }
export interface GoldAction extends GoldItem { owner: 'me' | 'remote'; task: string }
/** 議論の論点。all の各群のどれか1語が本文に出れば群を満たし、全群を満たせば「書けている」 */
export interface GoldFact { id: string; text: string; all: string[][] }
export interface GoldTopic { id: string; fromSec: number; toSec: number; title: string; keyTerms: string[]; offTopic?: boolean; facts?: GoldFact[] }
export interface GoldMinutes {
  formatVersion: 1
  stamp: string
  participants: { me: string; remote: string }
  actions: GoldAction[]
  decisions: (GoldItem & { text: string })[]
  questions: (GoldItem & { text: string })[]
  topics: GoldTopic[]
  glossary: { correct: string; wrong: string[] }[]
}

export interface EvalSegment { id: string; speaker: string; startMs: number; text: string }

export interface MinutesScore {
  /** Q1 */ internalSpeakerIds: number
  /** Q1 */ systemTexts: number
  /** Q2 */ topicCoverage: number
  /** Q3 */ actionRecall: number
  /** Q4 */ actionPrecision: number
  /** Q5 */ duplicateSentences: number
  /** Q6 */ timeCoverage: number
  /** Q7 */ glossaryErrors: number
  /** Q8 */ longHeadings: number
  /** Q9 議論の論点が書けている割合(正解議事録 v1 の facts) */ factRecall: number
  /** 参考 */ decisionRecall: number
  /** 参考 */ questionRecall: number
  counts: { actions: number; topics: number; decisions: number; questions: number }
  missedTopics: string[]
  missedActions: string[]
  missedFacts: string[]
}

export const PASS_LINES = {
  cloud: { topicCoverage: 0.9, actionRecall: 0.8, actionPrecision: 0.7, timeCoverage: 0.98, factRecall: 0.8 },
  local: { topicCoverage: 0.75, actionRecall: 0.5, actionPrecision: 0.7, timeCoverage: 0.98, factRecall: 0.5 }
} as const

interface Block { heading: string; text: string; sourceIds: string[] }

const SOURCES = /<!--\s*sources:\s*([^>]*?)\s*-->/gu

function sourceIds(text: string): string[] {
  return [...text.matchAll(SOURCES)].flatMap((match) => match[1].split(',').map((id) => id.trim()).filter(Boolean))
}

/** 議事録部分(文字起こし全文より前)を見出しで区切る */
function sections(markdown: string): Map<string, string> {
  const body = markdown.split(/^#{2,3} 文字起こし全文\s*$/mu)[0]
  const result = new Map<string, string>()
  const names: [string, RegExp][] = [
    ['actions', /Next Action/u], ['decisions', /決定事項/u], ['overview', /概要/u],
    ['details', /議事詳細/u], ['questions', /未解決/u], ['participants', /参加者/u]
  ]
  let current: string | null = null
  for (const line of body.split('\n')) {
    const heading = /^#{2,4} (.*)$/u.exec(line)
    const named = heading && names.find(([, pattern]) => pattern.test(heading[1]))
    if (named) { current = named[0]; result.set(current, ''); continue }
    if (current) result.set(current, `${result.get(current)}${line}\n`)
  }
  return result
}

function bullets(text: string): { line: string; sourceIds: string[] }[] {
  return text.split('\n').filter((line) => /^\s*[-*] /u.test(line)).map((line) => ({ line, sourceIds: sourceIds(line) }))
}

function topicBlocks(details: string): Block[] {
  const blocks: Block[] = []
  let current: Block | null = null
  for (const line of details.split('\n')) {
    const heading = /^#{3,6} (.*)$/u.exec(line)
    if (heading) { current = { heading: heading[1], text: '', sourceIds: [] }; blocks.push(current); continue }
    if (!current) continue
    current.text += `${line}\n`
    current.sourceIds.push(...sourceIds(line))
  }
  return blocks.filter((block) => !/未要約/u.test(block.heading))
}

function ownerOf(line: string): string {
  return /担当[:：]\s*([^/／)）]+)/u.exec(line)?.[1]?.trim() ?? ''
}

function ownerMatches(owner: string, gold: 'me' | 'remote', participants: GoldMinutes['participants']): boolean {
  const normalized = owner.replace(/（推定）|\(推定\)/gu, '').trim()
  if (!normalized || normalized === '未定') return false
  if (gold === 'me') return normalized === '自分' || normalized.includes(participants.me) || participants.me.includes(normalized)
  const remote = participants.remote.replace(/さん$/u, '')
  return normalized === '相手' || normalized.includes(remote)
}

export function scoreMinutes(markdown: string, segments: readonly EvalSegment[], gold: GoldMinutes): MinutesScore {
  const at = new Map(segments.map((segment) => [segment.id, segment.startMs / 1000]))
  const parts = sections(markdown)
  const times = (ids: readonly string[]): number[] => ids.flatMap((id) => at.get(id) ?? [])
  const near = (ids: readonly string[], evidence: readonly number[], window = 60): boolean =>
    times(ids).some((t) => evidence.some((e) => Math.abs(t - e) <= window))

  const actions = bullets(parts.get('actions') ?? '').filter((b) => /\[[ x]\]/u.test(b.line))
  const matchedGold = new Set<string>()
  let precise = 0
  for (const action of actions) {
    const owner = ownerOf(action.line)
    const hits = gold.actions.filter((g) => near(action.sourceIds, g.evidenceSec) && ownerMatches(owner, g.owner, gold.participants))
    hits.forEach((g) => matchedGold.add(g.id))
    if (hits.length) precise += 1
  }

  const topics = topicBlocks(parts.get('details') ?? '')
  const substantiveGold = gold.topics.filter((topic) => !topic.offTopic)
  const coveredTopics = substantiveGold.filter((g) => topics.some((block) =>
    times(block.sourceIds).some((t) => t >= g.fromSec - 5 && t <= g.toSec + 5) &&
    g.keyTerms.some((term) => `${block.heading}\n${block.text}`.toLocaleLowerCase().includes(term.toLocaleLowerCase()))))

  const offTopic = gold.topics.filter((topic) => topic.offTopic)
  const inOffTopic = (sec: number): boolean => offTopic.some((topic) => sec >= topic.fromSec && sec <= topic.toSec)
  const substantive = segments.filter((segment) => !isBackchannel(segment.text) && !inOffTopic(segment.startMs / 1000))
  const cited = new Set(topics.flatMap((block) => block.sourceIds))
  const timeCoverage = substantive.length ? substantive.filter((segment) => cited.has(segment.id)).length / substantive.length : 1

  const recall = (items: readonly GoldItem[], key: string): number => {
    if (!items.length) return 1
    const found = bullets(parts.get(key) ?? '')
    return items.filter((item) => found.some((b) => near(b.sourceIds, item.evidenceSec, 90))).length / items.length
  }

  const body = markdown.split(/^#{2,3} 文字起こし全文\s*$/mu)[0].replace(/<!--[\s\S]*?-->/gu, '')
  const glossaryErrors = gold.glossary.reduce((sum, entry) =>
    sum + entry.wrong.reduce((count, wrong) => count + body.split(wrong).length - 1, 0), 0)
  const violations = markdownViolations(markdown)
  const lowered = body.toLocaleLowerCase()
  const facts = gold.topics.filter((topic) => !topic.offTopic).flatMap((topic) => topic.facts ?? [])
  const missedFacts = facts.filter((fact) => !fact.all.every((group) => group.some((term) => lowered.includes(term.toLocaleLowerCase())))).map((fact) => fact.id)

  return {
    internalSpeakerIds: violations.internalSpeakerIds,
    systemTexts: violations.systemTexts,
    topicCoverage: substantiveGold.length ? coveredTopics.length / substantiveGold.length : 1,
    actionRecall: gold.actions.length ? matchedGold.size / gold.actions.length : 1,
    actionPrecision: actions.length ? precise / actions.length : 0,
    duplicateSentences: violations.duplicateSentences,
    timeCoverage,
    glossaryErrors,
    longHeadings: violations.longHeadings,
    factRecall: facts.length ? (facts.length - missedFacts.length) / facts.length : 1,
    decisionRecall: recall(gold.decisions, 'decisions'),
    questionRecall: recall(gold.questions, 'questions'),
    counts: { actions: actions.length, topics: topics.length, decisions: bullets(parts.get('decisions') ?? '').length, questions: bullets(parts.get('questions') ?? '').length },
    missedTopics: substantiveGold.filter((g) => !coveredTopics.includes(g)).map((g) => g.id),
    missedActions: gold.actions.filter((g) => !matchedGold.has(g.id)).map((g) => g.id),
    missedFacts
  }
}

export function passes(score: MinutesScore, backend: keyof typeof PASS_LINES): { pass: boolean; failed: string[] } {
  const line = PASS_LINES[backend]
  const failed = [
    score.internalSpeakerIds > 0 && 'Q1 internalSpeakerIds',
    score.systemTexts > 0 && 'Q1 systemTexts',
    score.topicCoverage < line.topicCoverage && 'Q2 topicCoverage',
    score.actionRecall < line.actionRecall && 'Q3 actionRecall',
    score.actionPrecision < line.actionPrecision && 'Q4 actionPrecision',
    score.duplicateSentences > 0 && 'Q5 duplicateSentences',
    score.timeCoverage < line.timeCoverage && 'Q6 timeCoverage',
    score.glossaryErrors > 0 && 'Q7 glossaryErrors',
    score.longHeadings > 0 && 'Q8 longHeadings',
    score.factRecall < line.factRecall && 'Q9 factRecall'
  ].filter((value): value is string => Boolean(value))
  return { pass: failed.length === 0, failed }
}
