/**
 * S35: 会議データ永続化 v2 の純ロジック —— 追記専用イベントログの読み書き。
 *
 * 会議フォルダ内 `segments.jsonl` が唯一の真実。1行=1イベント。
 * 同一segment idの修正(R17マージ/S19調停/S4-6送達補正)は**追記**され、
 * 読み込みは「同一idは最後が勝つ」で畳む=メモリ上のid上書きセマンティクスと1対1。
 *
 * 読み手の義務(S35-6): 未知フィールドは無視・未知kindはスキップ・壊れた行は捨てて
 * 続行(電源断で末尾行が書きかけになるのは正常系)。書き手の義務(S35-2): seqは
 * 会議内で明示的に単調増加(行順に頼らない。truncate後の追記事故を検知するため)。
 */
import type { TranscriptSegment } from './types'

export const MEETING_LOG_VERSION = 1

export type SegmentEvent =
  | { v: number; seq: number; at: number; kind: 'upsert'; segment: TranscriptSegment }
  | { v: number; seq: number; at: number; kind: 'remove'; id: string }
  | { v: number; seq: number; at: number; kind: 'meta'; meta: Record<string, unknown> }

/** 会議フォルダ直下 meeting.json(壁時計はここのt0WallMsだけに閉じる=S35-3) */
export interface MeetingMeta {
  formatVersion: number
  /** 将来の同期・共有キー(stamp=IDの弱点解消) */
  meetingId: string
  stamp: string
  t0WallMs: number
  myLang: string
  meetingLang: string
}

export function encodeEventLine(ev: SegmentEvent): string {
  return `${JSON.stringify(ev)}\n`
}

export interface ParsedEvents {
  events: SegmentEvent[]
  /** 捨てた行数(壊れた行+未知kind)。0以外は読めた範囲で続行した印 */
  dropped: number
  /** seqが逆行していたか(truncate後の追記など、ログの整合が疑わしい印) */
  seqRegression: boolean
}

/** 1行をイベントへ。形式不明はnull(捨てる判断は呼び出し側で数える) */
function parseLine(line: string): SegmentEvent | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if (typeof o.v !== 'number' || typeof o.seq !== 'number' || typeof o.at !== 'number') return null
  const base = { v: o.v, seq: o.seq, at: o.at }
  // 未知フィールドはここで自然に落ちる(必要なものだけ取り出す)
  if (o.kind === 'upsert' && typeof o.segment === 'object' && o.segment !== null) {
    return { ...base, kind: 'upsert', segment: o.segment as TranscriptSegment }
  }
  if (o.kind === 'remove' && typeof o.id === 'string') {
    return { ...base, kind: 'remove', id: o.id }
  }
  if (o.kind === 'meta' && typeof o.meta === 'object' && o.meta !== null) {
    return { ...base, kind: 'meta', meta: o.meta as Record<string, unknown> }
  }
  return null // 未知kind(将来形式)はスキップ=前方互換
}

export function parseEventLines(text: string): ParsedEvents {
  const events: SegmentEvent[] = []
  let dropped = 0
  let seqRegression = false
  let lastSeq = -Infinity
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const ev = parseLine(line)
    if (!ev) {
      dropped += 1
      continue
    }
    if (ev.seq <= lastSeq) seqRegression = true
    lastSeq = ev.seq
    events.push(ev)
  }
  return { events, dropped, seqRegression }
}

export interface FoldedMeeting {
  /** 初出順(表示は別途startMsで整列してよい)。同一idは最後のupsertが勝つ */
  segments: TranscriptSegment[]
  /** metaイベントの浅いマージ(保護アノテーションaudioProtected等) */
  meta: Record<string, unknown>
}

export function foldSegments(events: SegmentEvent[]): FoldedMeeting {
  const byId = new Map<string, TranscriptSegment>()
  const meta: Record<string, unknown> = {}
  for (const ev of events) {
    if (ev.kind === 'upsert') {
      byId.set(ev.segment.id, ev.segment) // Mapは初出位置を保つ=上書きでも表示順が動かない
    } else if (ev.kind === 'remove') {
      byId.delete(ev.id)
    } else if (ev.kind === 'meta') {
      Object.assign(meta, ev.meta)
    }
  }
  return { segments: [...byId.values()], meta }
}
