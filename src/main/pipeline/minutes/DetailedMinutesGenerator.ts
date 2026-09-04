import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { minutesTextsEquivalent } from '@shared/liveMinutes'
import { minutesDocumentMaxCompletionTokens } from '@shared/minutesDetail'
import { config } from '../../config'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import {
  verifiedMinutesFactKind,
  type MinutesFactKind
} from './MinutesFactLedger'

interface DetailedEvidence {
  evidenceId: string
  segmentId: string
  speaker: string
  startMs: number
  text: string
}

interface DetailedEntry {
  text: string
  speaker: string
  speakerInferred: boolean
  evidenceIds: string[]
}

interface DetailedAction extends DetailedEntry {
  owner: string
  ownerInferred: boolean
  deadline: string
  deadlineInferred: boolean
}

interface DetailedSection {
  title: string
  summaries: string[]
  evidenceIds: string[]
  details: DetailedEntry[]
}

interface DetailedParticipant {
  name: string
  organization: string
  role: string
  evidenceIds: string[]
}

interface DetailedMinutesDocument {
  sections: DetailedSection[]
  decisions: DetailedEntry[]
  actions: DetailedAction[]
  participants: DetailedParticipant[]
  evidenceCount: number
}

const SYSTEM_PROMPT = (lang: Lang): string => `あなたは壊れた自動文字起こしから、詳細で読める会議議事録を作る編集者です。
出力言語は${LANG_LABEL[lang]}。JSONだけを返してください。
{
  "sections":[{"title":"議題名","summary":"経緯・主張・応答・結論が分かる段落","evidenceIds":["E1"],"details":[{"text":"具体的な論議内容","speaker":"推定話者または入力の話者ID","evidenceIds":["E1"]}]}],
  "decisions":[{"text":"合意した内容","speaker":"話者","evidenceIds":["E1"]}],
  "actions":[{"text":"実行する作業","speaker":"発言者","owner":"担当者または未定","deadline":"期限または未定","evidenceIds":["E1"]}],
  "participants":[{"name":"氏名または匿名話者","organization":"所属または空文字","role":"役割または空文字","evidenceIds":["E1"]}]
}
- 入力の反復、言い直し、相づち、明らかな誤認識を整理し、同じ内容を重複させない
- 単なる箇条書きではなく、なぜその議論になり、誰が何を主張し、どう着地したかを詳しく残す
- すべてのsummary/detail/decision/action/participantに必ずevidenceIdsを付け、その根拠の範囲内で要約・文脈補正する
- 話者名は参加者情報、呼びかけ、自己言及、所属、応答関係から推定してよい。根拠に出ない氏名は作らず、不明なら入力の話者IDを使う
- 決定は合意・承認・方針確定の根拠がある場合だけ、actionは実行意思・依頼・担当・期限の根拠がある場合だけにする
- 期限や担当を合理的に推定する場合は値を返してよい。根拠がなければ未定とする
- 入力文をそのまま羅列せず、元の意味を保った読める文章にする`

function boundedText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return Array.from(value.trim()).slice(0, maxLength).join('')
}

function briefContext(brief: MeetingBrief): string {
  return boundedText([
    brief.agenda && `議題: ${brief.agenda}`,
    brief.participants && `参加者: ${brief.participants}`,
    brief.myRole && `自分の役割: ${brief.myRole}`
  ].filter(Boolean).join('\n'), 1_000)
}

function renderEvidencePrompt(evidence: DetailedEvidence[], brief: MeetingBrief): string {
  return JSON.stringify({ brief: briefContext(brief), evidence })
}

function splitEvidence(
  evidence: DetailedEvidence,
  brief: MeetingBrief,
  maxChars: number
): DetailedEvidence[] {
  if (renderEvidencePrompt([evidence], brief).length <= maxChars) return [evidence]
  const chars = Array.from(evidence.text)
  const fragments: DetailedEvidence[] = []
  let offset = 0
  let part = 1
  while (offset < chars.length) {
    let low = 1
    let high = chars.length - offset
    let accepted = 0
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const candidate = {
        ...evidence,
        evidenceId: `${evidence.evidenceId}.${part}`,
        text: chars.slice(offset, offset + middle).join('')
      }
      if (renderEvidencePrompt([candidate], brief).length <= maxChars) {
        accepted = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    if (accepted === 0) throw new Error('detailed minutes evidence metadata exceeds prompt limit')
    fragments.push({
      ...evidence,
      evidenceId: `${evidence.evidenceId}.${part}`,
      text: chars.slice(offset, offset + accepted).join('')
    })
    offset += accepted
    part += 1
  }
  return fragments
}

function chunkEvidence(
  evidence: DetailedEvidence[],
  brief: MeetingBrief,
  maxChars: number
): DetailedEvidence[][] {
  const chunks: DetailedEvidence[][] = []
  let current: DetailedEvidence[] = []
  const fragments = evidence.flatMap((entry) => splitEvidence(entry, brief, maxChars))
  for (const entry of fragments) {
    const candidate = [...current, entry]
    if (current.length > 0 && renderEvidencePrompt(candidate, brief).length > maxChars) {
      chunks.push(current)
      current = [entry]
    } else {
      current = candidate
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function evidenceFor(value: unknown, available: Map<string, DetailedEvidence>): DetailedEvidence[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: DetailedEvidence[] = []
  for (const id of value) {
    if (typeof id !== 'string' || seen.has(id)) continue
    const evidence = available.get(id)
    if (!evidence) continue
    seen.add(id)
    result.push(evidence)
  }
  return result
}

function defaultSpeaker(evidence: DetailedEvidence[]): string {
  const speakers = [...new Set(evidence.map((entry) => entry.speaker))]
  return speakers.length === 1 ? speakers[0] : 'S?'
}

function knownAttribution(candidate: string, corpus: string): boolean {
  if (/^(?:me|S\?|S\d+)$/u.test(candidate)) return corpus.includes(`${candidate}:`)
  if (candidate.length > 80) return false
  if (Array.from(candidate).length === 1) {
    return /\p{Script=Han}/u.test(candidate) && corpus.includes(candidate)
  }
  const parts = candidate.split(/[\s・／\/,、()（）]+/u).filter((part) => part.length >= 1)
  return parts.length > 0 && parts.every((part) => corpus.includes(part))
}

function attribution(
  value: unknown,
  evidence: DetailedEvidence[],
  corpus: string
): { value: string; inferred: boolean } {
  const candidate = boundedText(value, 80)
  const fallback = defaultSpeaker(evidence)
  if (!candidate || !knownAttribution(candidate, corpus)) return { value: fallback, inferred: false }
  return { value: candidate, inferred: candidate !== fallback }
}

function verifiedEntry(
  value: unknown,
  available: Map<string, DetailedEvidence>,
  corpus: string
): DetailedEntry | null {
  const record = recordOf(value)
  if (!record) return null
  const evidence = evidenceFor(record.evidenceIds, available)
  const text = boundedText(record.text, 1_500)
  if (evidence.length === 0 || !text) return null
  const speaker = attribution(record.speaker, evidence, corpus)
  return {
    text,
    speaker: speaker.value,
    speakerInferred: speaker.inferred,
    evidenceIds: evidence.map((entry) => entry.evidenceId)
  }
}

function supportsKind(kind: MinutesFactKind, evidence: DetailedEvidence[]): boolean {
  if (evidence.some((entry) => verifiedMinutesFactKind(kind, entry.text) === kind)) return true
  const text = evidence.map((entry) => entry.text).join('\n')
  if (kind === 'decision') {
    return /それで(?:いい|大丈夫)|異論なし|賛成|同意|問題(?:は)?(?:ありません|ない)|お願いします/iu.test(text)
  }
  if (kind === 'action') {
    return /(?:返信|送付|連絡|共有|準備|設定|提示|提出|着手|対応|確認|検討|実施|作成|進め)(?:し|する|させて)[^\n。]{0,24}(?:ます|たい|ください|お願い)/u.test(text)
  }
  return false
}

function uniqueEntries<T extends DetailedEntry>(entries: T[]): T[] {
  const unique: T[] = []
  for (const entry of entries) {
    if (unique.some((existing) => {
      const existingBase = existing.evidenceIds.length === 1
        ? existing.evidenceIds[0].split('.')[0]
        : ''
      const entryBase = entry.evidenceIds.length === 1
        ? entry.evidenceIds[0].split('.')[0]
        : ''
      // 一つの長いsegmentをprompt上限で分けた継続片は重複ではない。
      if (existingBase && existingBase === entryBase &&
        existing.evidenceIds[0] !== entry.evidenceIds[0]) return false
      return minutesTextsEquivalent(existing.text, entry.text)
    })) continue
    unique.push(entry)
  }
  return unique
}

function readEntries(
  value: unknown,
  available: Map<string, DetailedEvidence>,
  corpus: string,
  kind?: MinutesFactKind
): DetailedEntry[] {
  if (!Array.isArray(value)) return []
  return uniqueEntries(value.flatMap((candidate) => {
    const entry = verifiedEntry(candidate, available, corpus)
    if (!entry) return []
    const evidence = entry.evidenceIds.flatMap((id) => available.get(id) ?? [])
    return kind && !supportsKind(kind, evidence) ? [] : [entry]
  }))
}

function readActions(
  value: unknown,
  available: Map<string, DetailedEvidence>,
  corpus: string
): DetailedAction[] {
  if (!Array.isArray(value)) return []
  return uniqueEntries(value.flatMap((candidate) => {
    const record = recordOf(candidate)
    const entry = verifiedEntry(candidate, available, corpus)
    if (!record || !entry) return []
    const evidence = entry.evidenceIds.flatMap((id) => available.get(id) ?? [])
    if (!supportsKind('action', evidence)) return []
    const ownerCandidate = boundedText(record.owner, 80)
    const owner = ownerCandidate && knownAttribution(ownerCandidate, corpus)
      ? attribution(ownerCandidate, evidence, corpus)
      : { value: '未定', inferred: false }
    const deadline = boundedText(record.deadline, 120) || '未定'
    const evidenceText = evidence.map((item) => item.text).join('\n')
    return [{
      ...entry,
      owner: owner.value,
      ownerInferred: owner.inferred,
      deadline,
      deadlineInferred: deadline !== '未定' && !evidenceText.includes(deadline)
    }]
  }))
}

function readParticipants(
  value: unknown,
  available: Map<string, DetailedEvidence>,
  corpus: string
): DetailedParticipant[] {
  if (!Array.isArray(value)) return []
  const participants: DetailedParticipant[] = []
  for (const candidate of value) {
    const record = recordOf(candidate)
    if (!record) continue
    const evidence = evidenceFor(record.evidenceIds, available)
    const name = boundedText(record.name, 80)
    if (evidence.length === 0 || !name || !knownAttribution(name, corpus)) continue
    if (participants.some((entry) => entry.name === name)) continue
    participants.push({
      name,
      organization: boundedText(record.organization, 120),
      role: boundedText(record.role, 120),
      evidenceIds: evidence.map((entry) => entry.evidenceId)
    })
  }
  return participants
}

function fallbackDetails(evidence: DetailedEvidence[]): DetailedEntry[] {
  return evidence.map((entry) => ({
    text: entry.text,
    speaker: entry.speaker,
    speakerInferred: false,
    evidenceIds: [entry.evidenceId]
  }))
}

function readSections(
  value: unknown,
  available: Map<string, DetailedEvidence>,
  corpus: string
): DetailedSection[] {
  const candidates = Array.isArray(value) ? value : []
  const sections: DetailedSection[] = []
  const claimed = new Set<string>()
  for (const candidate of candidates) {
    const record = recordOf(candidate)
    if (!record) continue
    const title = boundedText(record.title, 120)
    const summary = boundedText(record.summary, 2_500)
    const sectionEvidence = evidenceFor(record.evidenceIds, available)
    const details = readEntries(record.details, available, corpus).flatMap((entry) => {
      const fresh = entry.evidenceIds.filter((id) => !claimed.has(id))
      if (fresh.length === 0) return []
      fresh.forEach((id) => claimed.add(id))
      return [{ ...entry, evidenceIds: fresh }]
    })
    const referenced = [...new Set([
      ...sectionEvidence.map((entry) => entry.evidenceId),
      ...details.flatMap((entry) => entry.evidenceIds)
    ])]
    if (!title || (!summary && details.length === 0) || referenced.length === 0) continue
    sections.push({ title, summaries: summary ? [summary] : [], evidenceIds: referenced, details })
  }

  const uncovered = [...available.values()].filter((entry) => !claimed.has(entry.evidenceId))
  if (uncovered.length > 0) {
    sections.push({
      title: sections.length === 0 ? '議論の詳細' : '補足・発言記録',
      summaries: [],
      evidenceIds: uncovered.map((entry) => entry.evidenceId),
      details: fallbackDetails(uncovered)
    })
  }
  return sections
}

function mergeSections(sections: DetailedSection[]): DetailedSection[] {
  const merged: DetailedSection[] = []
  for (const section of sections) {
    const existing = merged.find((candidate) => minutesTextsEquivalent(candidate.title, section.title))
    if (!existing) {
      merged.push({
        ...section,
        summaries: [...section.summaries],
        evidenceIds: [...section.evidenceIds],
        details: [...section.details]
      })
      continue
    }
    for (const summary of section.summaries) {
      if (!existing.summaries.some((value) => minutesTextsEquivalent(value, summary))) {
        existing.summaries.push(summary)
      }
    }
    existing.evidenceIds = [...new Set([...existing.evidenceIds, ...section.evidenceIds])]
    existing.details = uniqueEntries([...existing.details, ...section.details])
  }
  return merged
}

function sourceComment(evidenceIds: string[], all: Map<string, DetailedEvidence>): string {
  const segmentIds = [...new Set(evidenceIds.flatMap((id) => {
    const evidence = all.get(id)
    return evidence ? [evidence.segmentId] : []
  }))]
  const safeIds = segmentIds
    .map((id) => id.replace(/[^a-zA-Z0-9_.:-]/gu, '').replace(/--+/gu, '-'))
    .filter(Boolean)
  return safeIds.length > 0 ? ` <!-- sources: ${safeIds.join(', ')} -->` : ''
}

function shownAttribution(value: string, inferred: boolean): string {
  return `${value}${inferred ? '（推定）' : ''}`
}

function markdownList(lines: string[]): string {
  return lines.length > 0 ? lines.join('\n') : 'なし'
}

function renderDocument(
  document: DetailedMinutesDocument,
  evidence: DetailedEvidence[],
  brief: MeetingBrief
): string {
  const all = new Map(evidence.map((entry) => [entry.evidenceId, entry]))
  const overview = document.sections.flatMap((section) => section.summaries)
  const actions = document.actions.map((action) => {
    const owner = shownAttribution(action.owner, action.ownerInferred)
    const deadline = `${action.deadline}${action.deadlineInferred ? '（推定）' : ''}`
    return `- [ ] **${action.text}（担当: ${owner} / 期限: ${deadline}）**${sourceComment(action.evidenceIds, all)}`
  })
  const decisions = document.decisions.map((decision) =>
    `- ${decision.text}（${shownAttribution(decision.speaker, decision.speakerInferred)}）${sourceComment(decision.evidenceIds, all)}`
  )
  const sections = document.sections.flatMap((section) => [
    `### ${section.title}`,
    ...section.summaries,
    ...section.details.map((detail) =>
      `- ${detail.text}（${shownAttribution(detail.speaker, detail.speakerInferred)}）${sourceComment(detail.evidenceIds, all)}`
    ),
    ''
  ])
  const inferredParticipants = document.participants.map((participant) => {
    const suffix = [participant.organization, participant.role].filter(Boolean).join(' / ')
    return `- ${participant.name}${suffix ? `（${suffix}）` : ''}${sourceComment(participant.evidenceIds, all)}`
  })
  const participants = inferredParticipants.length > 0
    ? inferredParticipants
    : brief.participants
      ? [`- ${brief.participants}`]
      : []

  return [
    '## 🎯 Next Action（最重要）',
    markdownList(actions),
    '',
    '## ✅ 決定事項',
    markdownList(decisions),
    '',
    '## 📋 概要',
    overview.length > 0
      ? overview.join('\n\n')
      : `${document.evidenceCount}件の重複を除いた確定発言から議事録を作成した。`,
    '',
    '## 💬 議事詳細',
    ...sections,
    '## 👥 参加者',
    markdownList(participants)
  ].join('\n')
}

/**
 * 保存・エクスポート専用。Live投影と分離し、各生成チャンクに根拠IDを必須化する。
 * モデルが応答できないチャンクは原文項目へ縮退し、会議全体の保存は継続する。
 */
export class DetailedMinutesGenerator {
  constructor(private readonly llm: Llm) {}

  async generate(
    segments: TranscriptSegment[],
    brief: MeetingBrief,
    lang: Lang
  ): Promise<string> {
    const evidence: DetailedEvidence[] = []
    for (const segment of [...segments].filter((entry) => entry.isFinal).sort(compareTranscriptSegments)) {
      const text = segment.translations?.[lang]?.trim() || segment.text.trim()
      if (!text) continue
      // 壊れたSTTが同一話者の文を繰り返しても、詳細生成の材料を汚染しない。
      if (evidence.some((entry) =>
        entry.speaker === segment.speaker && minutesTextsEquivalent(entry.text, text)
      )) continue
      evidence.push({
        evidenceId: `E${evidence.length + 1}`,
        segmentId: segment.id,
        speaker: segment.speaker,
        startMs: segment.startMs,
        text
      })
    }
    if (evidence.length === 0) return '> 確定発言がないため、議事録を生成できません。'

    const maxPromptChars = Math.max(1_200, config.appleFm.maxPromptChars - 1_200)
    const chunks = chunkEvidence(evidence, brief, maxPromptChars)
    const runtimeEvidence = chunks.flat()
    const corpus = `${briefContext(brief)}\n${evidence.map((entry) => `${entry.speaker}: ${entry.text}`).join('\n')}`
    const sections: DetailedSection[] = []
    const decisions: DetailedEntry[] = []
    const actions: DetailedAction[] = []
    const participants: DetailedParticipant[] = []

    for (const chunk of chunks) {
      const available = new Map(chunk.map((entry) => [entry.evidenceId, entry]))
      let parsed: Record<string, unknown> = {}
      try {
        const response = await this.llm.client.chat.completions.create({
          model: this.llm.qualityModel,
          max_completion_tokens: minutesDocumentMaxCompletionTokens('detailed'),
          ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
          messages: [
            { role: 'system', content: SYSTEM_PROMPT(lang) },
            { role: 'user', content: renderEvidencePrompt(chunk, brief) }
          ]
        })
        parsed = parseJsonLoose(response.choices[0]?.message?.content ?? '')
      } catch {
        // 他chunkの成果と全体ファイルを失わない。readSectionsが原文へ縮退する。
      }
      sections.push(...readSections(parsed.sections, available, corpus))
      decisions.push(...readEntries(parsed.decisions, available, corpus, 'decision'))
      actions.push(...readActions(parsed.actions, available, corpus))
      participants.push(...readParticipants(parsed.participants, available, corpus))
    }

    return renderDocument({
      sections: mergeSections(sections),
      decisions: uniqueEntries(decisions),
      actions: uniqueEntries(actions),
      participants: participants.filter((participant, index) =>
        participants.findIndex((candidate) => candidate.name === participant.name) === index
      ),
      evidenceCount: evidence.length
    }, runtimeEvidence, brief)
  }
}
