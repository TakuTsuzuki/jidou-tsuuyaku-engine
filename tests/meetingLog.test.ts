import { describe, expect, it } from 'vitest'
import {
  MEETING_LOG_VERSION,
  encodeEventLine,
  parseEventLines,
  foldSegments,
  type SegmentEvent
} from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'

const seg = (id: string, text: string, extra: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'en',
  text,
  isFinal: true,
  startMs: 1000,
  endMs: 2000,
  ...extra
})

const upsert = (seq: number, s: TranscriptSegment): SegmentEvent => ({
  v: MEETING_LOG_VERSION,
  seq,
  at: seq * 100,
  kind: 'upsert',
  segment: s
})

/**
 * S35-2: segments.jsonl(追記専用イベントログ)の読み書き。
 * 「同一idは最後が勝つ」=メモリ上のid上書きセマンティクスと1対1であること、
 * 壊れた行・未知の形式に対して読み手が停止しないこと(S35-6)を固定する。
 */
describe('S35-2 イベントログの畳み込み(last-wins)', () => {
  it('同一idの追記は最後が勝つ(S4-6送達補正の上書きと同型)', () => {
    const events = [
      upsert(1, seg('a', 'First sentence. Second sentence.')),
      upsert(2, seg('b', 'other')),
      upsert(3, seg('a', 'First sentence.(送出中断)'))
    ]
    const { segments } = foldSegments(events)
    expect(segments.map((s) => s.text)).toEqual(['First sentence.(送出中断)', 'other'])
  })

  it('上書きされても表示順(初出順)は保たれる', () => {
    const events = [
      upsert(1, seg('a', 'v1')),
      upsert(2, seg('b', 'b')),
      upsert(3, seg('a', 'v2'))
    ]
    expect(foldSegments(events).segments.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('removeは畳み込みから消し、後続のupsertで復活できる', () => {
    const events: SegmentEvent[] = [
      upsert(1, seg('a', 'x')),
      { v: 1, seq: 2, at: 200, kind: 'remove', id: 'a' },
      upsert(3, seg('a', 'restored'))
    ]
    const { segments } = foldSegments(events)
    expect(segments).toHaveLength(1)
    expect(segments[0].text).toBe('restored')
  })

  it('metaイベントは浅くマージされ、segmentsに影響しない(保護アノテーション等)', () => {
    const events: SegmentEvent[] = [
      upsert(1, seg('a', 'x')),
      { v: 1, seq: 2, at: 200, kind: 'meta', meta: { audioProtected: true } },
      { v: 1, seq: 3, at: 300, kind: 'meta', meta: { title: '定例' } }
    ]
    const { segments, meta } = foldSegments(events)
    expect(segments).toHaveLength(1)
    expect(meta).toEqual({ audioProtected: true, title: '定例' })
  })
})

describe('S35-5/S35-6 行の頑健性(電源断・前方互換)', () => {
  it('encode→parseで往復する', () => {
    const ev = upsert(1, seg('a', 'こんにちは', { translations: { en: 'hello' } }))
    const { events, dropped } = parseEventLines(encodeEventLine(ev))
    expect(dropped).toBe(0)
    expect(events).toEqual([ev])
  })

  it('末尾の書きかけ行(電源断truncate)は捨てて、それ以前は全部読む', () => {
    const good = encodeEventLine(upsert(1, seg('a', 'x'))) + encodeEventLine(upsert(2, seg('b', 'y')))
    const truncated = good + '{"v":1,"seq":3,"at":300,"kind":"ups'
    const { events, dropped } = parseEventLines(truncated)
    expect(events).toHaveLength(2)
    expect(dropped).toBe(1)
  })

  it('未知のkindはスキップし、既知のイベントは生きる(前方互換)', () => {
    const future = '{"v":9,"seq":2,"at":200,"kind":"reaction","emoji":"👍"}\n'
    const text = encodeEventLine(upsert(1, seg('a', 'x'))) + future
    const { events, dropped } = parseEventLines(text)
    expect(events).toHaveLength(1)
    expect(dropped).toBe(1)
  })

  it('未知のフィールドは無視して読める(新しいアプリが足した項目)', () => {
    const line = '{"v":1,"seq":1,"at":100,"kind":"remove","id":"a","futureField":123}\n'
    const { events } = parseEventLines(line)
    expect(events).toEqual([{ v: 1, seq: 1, at: 100, kind: 'remove', id: 'a' }])
  })

  it('空行・空文字は静かに無視する', () => {
    expect(parseEventLines('').events).toEqual([])
    expect(parseEventLines('\n\n').events).toEqual([])
  })

  it('seqの逆行を検知できる(truncate後の追記事故の検出)', () => {
    const text =
      encodeEventLine(upsert(5, seg('a', 'x'))) + encodeEventLine(upsert(3, seg('b', 'y')))
    const { seqRegression } = parseEventLines(text)
    expect(seqRegression).toBe(true)
  })

  it('CORE-5: zh/ja混在の本文・訳が往復で壊れない', () => {
    const ev = upsert(1, seg('z', '我们下周五进行预算审查', { lang: 'zh', translations: { ja: '来週金曜に予算審査を行います' } }))
    const { events } = parseEventLines(encodeEventLine(ev))
    expect(events[0]).toEqual(ev)
  })
})
