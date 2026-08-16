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

export function encodeEventLine(ev: SegmentEvent | AudioEvent): string {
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

// ---- S35-4: audio.jsonl(音声チャンクのメタイベント) ----

export type AudioChannel = 'remote' | 'mic' | 'ai'

export type AudioEvent =
  | {
      v: number
      seq: number
      at: number
      kind: 'chunk-open'
      chunk: { path: string; channel: AudioChannel; startMs: number; sampleRate: number }
    }
  | { v: number; seq: number; at: number; kind: 'chunk-close'; path: string; durationMs: number }
  | { v: number; seq: number; at: number; kind: 'purged'; path: string }

/** 畳み込み後のチャンク像。closed=false はクラッシュ中断の印(S35-4) */
export interface AudioChunk {
  path: string
  channel: AudioChannel
  /** 会議相対ms(S35-3)。発言のstartMs/endMsからこのチャンク内オフセットを計算する */
  startMs: number
  sampleRate: number
  durationMs: number | null
  closed: boolean
  purged: boolean
}

function parseAudioLine(line: string): AudioEvent | null {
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
  if (o.kind === 'chunk-open' && typeof o.chunk === 'object' && o.chunk !== null) {
    const c = o.chunk as Record<string, unknown>
    if (
      typeof c.path === 'string' &&
      (c.channel === 'remote' || c.channel === 'mic' || c.channel === 'ai') &&
      typeof c.startMs === 'number' &&
      typeof c.sampleRate === 'number'
    ) {
      return {
        ...base,
        kind: 'chunk-open',
        chunk: { path: c.path, channel: c.channel, startMs: c.startMs, sampleRate: c.sampleRate }
      }
    }
    return null
  }
  if (o.kind === 'chunk-close' && typeof o.path === 'string' && typeof o.durationMs === 'number') {
    return { ...base, kind: 'chunk-close', path: o.path, durationMs: o.durationMs }
  }
  if (o.kind === 'purged' && typeof o.path === 'string') {
    return { ...base, kind: 'purged', path: o.path }
  }
  return null // 未知kindはスキップ=前方互換(S35-6)
}

export function parseAudioEventLines(text: string): {
  events: AudioEvent[]
  dropped: number
} {
  const events: AudioEvent[] = []
  let dropped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const ev = parseAudioLine(line)
    if (ev) events.push(ev)
    else dropped += 1
  }
  return { events, dropped }
}

export function foldAudioChunks(events: AudioEvent[]): AudioChunk[] {
  const byPath = new Map<string, AudioChunk>()
  for (const ev of events) {
    if (ev.kind === 'chunk-open') {
      byPath.set(ev.chunk.path, {
        ...ev.chunk,
        durationMs: null,
        closed: false,
        purged: false
      })
    } else if (ev.kind === 'chunk-close') {
      const chunk = byPath.get(ev.path)
      if (chunk) {
        chunk.durationMs = ev.durationMs
        chunk.closed = true
      }
    } else if (ev.kind === 'purged') {
      const chunk = byPath.get(ev.path)
      if (chunk) chunk.purged = true
    }
  }
  return [...byPath.values()]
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
