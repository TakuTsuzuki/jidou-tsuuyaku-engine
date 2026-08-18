import { estimateTokens } from '../profile/tokens'

export interface MeetingPerson {
  name: string
  affiliation?: string
  role?: string
}

export interface MeetingState {
  domain: string
  people: MeetingPerson[]
  terms: string[]
  flow: string
}

const MAX_PEOPLE = 8
const MAX_TERMS = 12
const MAX_FLOW_CODE_UNITS = 999

function graphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  if (Segmenter) {
    const segmenter = new Segmenter(undefined, { granularity: 'grapheme' })
    return Array.from(segmenter.segment(text), (segment) => segment.segment)
  }
  return Array.from(text)
}

/** 書記素を壊さず、指定したJS文字列長未満へ収める。 */
function truncateToCodeUnits(text: string, maxCodeUnits: number): string {
  let result = ''
  for (const unit of graphemes(text)) {
    if (result.length + unit.length > maxCodeUnits) break
    result += unit
  }
  return result
}

/** contextDigestと同じく、書記素単位で推定トークン上限へ切り詰める。 */
function truncateToTokens(text: string, maxTokens: number, ellipsis = '…'): string {
  if (maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text

  const units = graphemes(text)
  let lo = 0
  let hi = units.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateTokens(units.slice(0, mid).join('') + ellipsis) <= maxTokens) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? units.slice(0, lo).join('') + ellipsis : ''
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return normalized || undefined
}

/** S30-12: LLM出力をフィールド単位で検査し、安全なMeetingStateへ落とす。 */
export function normalizeMeetingState(raw: unknown): MeetingState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  const domainValue = optionalString(record.domain)
  const domain = domainValue?.split(/\r?\n/, 1)[0].trim() ?? ''
  const people = Array.isArray(record.people)
    ? record.people
        .flatMap((value): MeetingPerson[] => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return []
          const person = value as Record<string, unknown>
          const name = optionalString(person.name)
          if (!name) return []
          const affiliation = optionalString(person.affiliation)
          const role = optionalString(person.role)
          return [{ name, ...(affiliation ? { affiliation } : {}), ...(role ? { role } : {}) }]
        })
        .slice(0, MAX_PEOPLE)
    : []
  const terms = Array.isArray(record.terms)
    ? record.terms
        .flatMap((value): string[] => {
          const term = optionalString(value)
          return term ? [term] : []
        })
        .slice(0, MAX_TERMS)
    : []
  const flowValue = optionalString(record.flow) ?? ''
  const flow = truncateToCodeUnits(flowValue, MAX_FLOW_CODE_UNITS)

  if (!domain && people.length === 0 && terms.length === 0 && !flow) return null
  return { domain, people, terms, flow }
}

function renderPerson(person: MeetingPerson): string {
  const details = [person.affiliation, person.role].filter(Boolean)
  return details.length > 0 ? `${person.name}(${details.join('・')})` : person.name
}

function renderLines(state: MeetingState): string {
  return [
    state.domain && `分野: ${state.domain}`,
    state.people.length > 0 && `人物: ${state.people.map(renderPerson).join('、')}`,
    state.terms.length > 0 && `重要用語: ${state.terms.join('、')}`,
    state.flow && `流れ: ${state.flow}`
  ]
    .filter(Boolean)
    .join('\n')
}

/** S36-2: 情報の優先度を保ちながら、状態を必ず指定上限へ収める。 */
export function renderMeetingState(state: MeetingState, maxTokens: number): string {
  const limit =
    maxTokens === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(maxTokens)
        ? Math.max(0, Math.floor(maxTokens))
        : 0
  if (limit <= 0) return ''

  const rendered: MeetingState = {
    domain: state.domain,
    people: state.people.map((person) => ({ ...person })),
    terms: [...state.terms],
    flow: state.flow
  }
  let candidate = renderLines(rendered)

  // 優先度: terms → people → flow末尾。分野は最後まで保持する。
  while (estimateTokens(candidate) > limit && rendered.terms.length > 0) {
    rendered.terms.pop()
    candidate = renderLines(rendered)
  }
  while (estimateTokens(candidate) > limit && rendered.people.length > 0) {
    rendered.people.pop()
    candidate = renderLines(rendered)
  }
  if (estimateTokens(candidate) > limit && rendered.flow) {
    rendered.flow = ''
    const withoutFlow = renderLines(rendered)
    const flowBudget = limit - estimateTokens(withoutFlow ? `${withoutFlow}\n流れ: ` : '流れ: ')
    rendered.flow = truncateToTokens(state.flow, flowBudget)
    candidate = renderLines(rendered)
  }

  if (estimateTokens(candidate) <= limit) return candidate

  // domain自体が過大、または見出しすら入らない極小上限でも保証を破らない。
  rendered.flow = ''
  rendered.domain = ''
  const domainBudget = limit - estimateTokens('分野: ')
  rendered.domain = truncateToTokens(state.domain, domainBudget)
  candidate = renderLines(rendered)
  return estimateTokens(candidate) <= limit ? candidate : ''
}
