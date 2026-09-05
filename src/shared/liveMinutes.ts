import type { LiveMinutes } from './types'
import {
  minutesDetailMaxItems,
  type MinutesDetail
} from './minutesDetail'

/**
 * S30-12: LLM出力(自由形式JSON)→ LiveMinutes への正規化(純関数)。
 *
 * LLMはスキーマを指示しても要素の形を守らない。実測(2026-08-11 Apple FM):
 * `actionItems` を文字列ではなく `{task, deadline}` / `{content}` のオブジェクトで返し、
 * それがそのままrendererへ渡って **React が "Objects are not valid as a React child" で
 * 例外→画面が真っ暗** になった。
 *
 * したがって型アサーション(`as string[]`)ではなく、**要素ごとに実際の型を検査して
 * 文字列へ落とす**。ここがmain→rendererの唯一の関門。
 */

/** オブジェクトから本文らしいキーを拾う優先順(LLMが使いがちな名前) */
const TEXT_KEYS = ['text', 'content', 'task', 'item', 'description', 'title', 'issue', 'question']
/** 本文に添える補足(担当・期限)。「担当: 内容(期限)」表記へ寄せる */
const OWNER_KEYS = ['owner', 'assignee', 'speaker', 'who', '担当']
const DUE_KEYS = ['deadline', 'due', 'dueDate', 'when', '期限']

function pick(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** 任意の値を表示可能な1行テキストへ。復元できなければ空文字(=呼び出し側で捨てる) */
export function toDisplayText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return value.map(toDisplayText).filter(Boolean).join(' / ')
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const body = pick(record, TEXT_KEYS)
    if (body === '') {
      // 想定外の形。表示はできるが読みにくいのでJSONのまま出さず、値だけ連結する
      const values = Object.values(record).map(toDisplayText).filter(Boolean)
      return values.join(' ')
    }
    const owner = pick(record, OWNER_KEYS)
    const due = pick(record, DUE_KEYS)
    return `${owner ? `${owner}: ` : ''}${body}${due ? `(${due})` : ''}`
  }
  return ''
}

function truncateText(value: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  const chars = [...value]
  if (chars.length <= maxChars) return value
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

function canonicalText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

function dedupeBy<T>(values: T[], key: (value: T) => string): T[] {
  const seen = new Set<string>()
  return values.filter((value) => {
    const canonical = key(value)
    if (canonical === '' || seen.has(canonical)) return false
    seen.add(canonical)
    return true
  })
}

function toTextList(value: unknown, maxItems = Number.POSITIVE_INFINITY, maxItemChars = 360): string[] {
  if (!Array.isArray(value)) return []
  const texts = value
    .map(toDisplayText)
    .filter((text) => text !== '')
    .map((text) => truncateText(text, maxItemChars))
  return dedupeBy(texts, canonicalText).slice(0, maxItems)
}

function toPoints(
  value: unknown,
  maxItems = Number.POSITIVE_INFINITY,
  maxItemChars = 360,
  allowedSpeakers?: ReadonlySet<string>
): LiveMinutes['points'] {
  if (!Array.isArray(value)) return []
  const points = value
    .map((entry) => {
      if (typeof entry === 'string') return { speaker: 'S?', text: entry.trim() }
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        const speaker = pick(record, ['speaker', 'who', 'name', '話者'])
        const text = toDisplayText({ ...record, speaker: undefined })
        return {
          speaker: speaker && (!allowedSpeakers || allowedSpeakers.has(speaker)) ? speaker : 'S?',
          text: truncateText(text, maxItemChars)
        }
      }
      return { speaker: 'S?', text: '' }
    })
    .filter((point) => point.text !== '')
  return dedupeBy(points, (point) => `${point.speaker}\u0000${canonicalText(point.text)}`)
    .slice(0, maxItems)
}

function toLine(value: unknown): string {
  return toDisplayText(value)
}

export interface LiveMinutesNormalizationOptions {
  detail?: MinutesDetail
  allowedSpeakers?: readonly string[]
  maxStateChars?: number
}

function capStateChars(live: LiveMinutes, maxStateChars: number): LiveMinutes {
  if (!Number.isFinite(maxStateChars)) return live
  const limit = Math.max(256, Math.floor(maxStateChars))
  while (JSON.stringify(live).length > limit) {
    const lists = [live.points, live.decisions, live.actionItems ?? [], live.openQuestions]
    const longest = lists.reduce<(typeof lists)[number] | null>(
      (selected, list) => !selected || list.length > selected.length ? list : selected,
      null
    )
    if (longest && longest.length > 0) {
      longest.pop()
      continue
    }
    if ((live.overview ?? '').length > 80) {
      live.overview = truncateText(live.overview ?? '', Math.max(80, (live.overview ?? '').length - 80))
      continue
    }
    if (live.currentIssue.length > 40) {
      live.currentIssue = truncateText(live.currentIssue, Math.max(40, live.currentIssue.length - 40))
      continue
    }
    if ((live.overview ?? '').length > 0) {
      live.overview = truncateText(live.overview ?? '', Math.max(0, (live.overview ?? '').length - 20))
      continue
    }
    if (live.currentIssue.length > 0) {
      live.currentIssue = truncateText(live.currentIssue, Math.max(0, live.currentIssue.length - 20))
      continue
    }
    break
  }
  return live
}

/** LLMの生JSONから、rendererへ渡して安全かつ有界なLiveMinutesを作る。 */
export function normalizeLiveMinutes(
  parsed: Record<string, unknown>,
  options: LiveMinutesNormalizationOptions = {}
): LiveMinutes {
  const maxItems = options.detail
    ? minutesDetailMaxItems(options.detail)
    : Number.POSITIVE_INFINITY
  const allowedSpeakers = options.allowedSpeakers
    ? new Set(options.allowedSpeakers)
    : undefined
  const live: LiveMinutes = {
    currentIssue: truncateText(toLine(parsed.currentIssue), 200),
    overview: truncateText(toLine(parsed.overview), 1_200),
    points: toPoints(parsed.points, maxItems, 360, allowedSpeakers),
    decisions: toTextList(parsed.decisions, maxItems),
    actionItems: toTextList(parsed.actionItems, maxItems),
    openQuestions: toTextList(parsed.openQuestions, maxItems)
  }
  return capStateChars(live, options.maxStateChars ?? Number.POSITIVE_INFINITY)
}
