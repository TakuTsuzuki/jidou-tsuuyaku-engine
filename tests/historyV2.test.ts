// S35 Phase3: 履歴の両形式読み(新=会議フォルダ/旧=md閲覧専用)(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { encodeEventLine, foldMeetingSession, MEETING_LOG_VERSION } from '@shared/meetingLog'
import { mergeHistoryEntries, type HistoryEntry } from '@shared/history'
import type { TranscriptSegment } from '@shared/types'

const seg = (id: string, text: string, startMs = 0): TranscriptSegment => ({
  id,
  speaker: id.startsWith('me') ? 'me' : 'S1',
  lang: 'en',
  text,
  isFinal: true,
  startMs,
  endMs: startMs + 1000
})

const line = (seq: number, segment: TranscriptSegment): string =>
  encodeEventLine({ v: MEETING_LOG_VERSION, seq, at: seq * 100, kind: 'upsert', segment })

const validMeta = JSON.stringify({
  formatVersion: 1,
  meetingId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  stamp: 'meeting-20260816-120000',
  t0WallMs: 1_700_000_000_000,
  myLang: 'ja',
  meetingLang: 'zh' // CORE-5: 非既定ペア
})

describe('S35 Phase3 foldMeetingSession: 会議フォルダの閲覧データ+ヘルス', () => {
  it('正常系: segments畳み込み+meeting.json解釈、ヘルスは全て健全', () => {
    const text = line(1, seg('a', 'hello', 0)) + line(2, seg('me-u1', 'こんにちは', 2000))
    const r = foldMeetingSession(text, validMeta)
    expect(r.segments.map((s) => s.id)).toEqual(['a', 'me-u1'])
    expect(r.meetingMeta?.meetingLang).toBe('zh')
    expect(r.health).toEqual({ dropped: 0, seqRegression: false, metaBroken: false })
  })

  it('meeting.json破損(壊れたJSON)でもsegments.jsonlから閲覧を継続する(フォールバック)', () => {
    const text = line(1, seg('a', 'hello'))
    const r = foldMeetingSession(text, '{"formatVersion": 1, "stamp": ')
    expect(r.segments).toHaveLength(1)
    expect(r.meetingMeta).toBeNull()
    expect(r.health.metaBroken).toBe(true)
  })

  it('meeting.json欠落(null)もmetaBroken扱いで閲覧は継続する', () => {
    const r = foldMeetingSession(line(1, seg('a', 'x')), null)
    expect(r.segments).toHaveLength(1)
    expect(r.health.metaBroken).toBe(true)
  })

  it('必須フィールド欠落のmeeting.jsonは破損として扱う(型が合わない値で落ちない)', () => {
    const r = foldMeetingSession(line(1, seg('a', 'x')), JSON.stringify({ formatVersion: 'x' }))
    expect(r.meetingMeta).toBeNull()
    expect(r.health.metaBroken).toBe(true)
  })

  it('電源断truncate(壊れた末尾行)はdroppedへ数え、読めた範囲で閲覧する', () => {
    const text = line(1, seg('a', 'x')) + '{"v":1,"seq":2,"at":200,"kind":"ups'
    const r = foldMeetingSession(text, validMeta)
    expect(r.segments).toHaveLength(1)
    expect(r.health.dropped).toBe(1)
    expect(r.health.metaBroken).toBe(false)
  })

  it('seq逆行(truncate後の追記)をヘルスとして報告する', () => {
    const text = line(5, seg('a', 'x')) + line(2, seg('b', 'y'))
    const r = foldMeetingSession(text, validMeta)
    expect(r.health.seqRegression).toBe(true)
    expect(r.segments).toHaveLength(2) // 報告するが捨てない(読めるものは見せる)
  })

  it('metaイベント(audioProtected等)は畳み込んでmetaへ返す(S35-9の保護印の読み口)', () => {
    const text =
      line(1, seg('a', 'x')) +
      encodeEventLine({
        v: MEETING_LOG_VERSION,
        seq: 2,
        at: 200,
        kind: 'meta',
        meta: { audioProtected: true }
      })
    const r = foldMeetingSession(text, validMeta)
    expect(r.meta.audioProtected).toBe(true)
  })
})

describe('S35 Phase3 mergeHistoryEntries: 両形式の一覧マージ', () => {
  const e = (stamp: string, startedAtMs: number): HistoryEntry => ({
    stamp,
    title: stamp,
    startedAtMs,
    hasMinutes: false,
    hasRecording: false,
    folderId: null
  })

  it('同一stampは新形式(v2)が勝ち、全体は新しい順に並ぶ', () => {
    const v2 = [e('meeting-20260816-120000', 2000)]
    const md = [
      { ...e('meeting-20260816-120000', 2000), title: 'md側(負けるべき)' },
      e('meeting-20260815-110000', 1000),
      e('meeting-20260817-130000', 3000)
    ]
    const merged = mergeHistoryEntries(v2, md)
    expect(merged.map((x) => x.stamp)).toEqual([
      'meeting-20260817-130000',
      'meeting-20260816-120000',
      'meeting-20260815-110000'
    ])
    expect(merged[1].title).toBe('meeting-20260816-120000') // v2側
  })
})
