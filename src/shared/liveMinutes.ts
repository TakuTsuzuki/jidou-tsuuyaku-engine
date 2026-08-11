import type { LiveMinutes } from './types'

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

function toTextList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(toDisplayText).filter((text) => text !== '')
}

function toPoints(value: unknown): LiveMinutes['points'] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry) => {
      if (typeof entry === 'string') return { speaker: 'S?', text: entry.trim() }
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>
        const speaker = pick(record, ['speaker', 'who', 'name', '話者'])
        const text = toDisplayText({ ...record, speaker: undefined })
        return { speaker: speaker || 'S?', text }
      }
      return { speaker: 'S?', text: '' }
    })
    .filter((point) => point.text !== '')
}

function toLine(value: unknown): string {
  return toDisplayText(value)
}

/** LLMの生JSONから、rendererへ渡して安全なLiveMinutesを作る。 */
export function normalizeLiveMinutes(parsed: Record<string, unknown>): LiveMinutes {
  return {
    currentIssue: toLine(parsed.currentIssue),
    overview: toLine(parsed.overview),
    points: toPoints(parsed.points),
    decisions: toTextList(parsed.decisions),
    actionItems: toTextList(parsed.actionItems),
    openQuestions: toTextList(parsed.openQuestions)
  }
}
