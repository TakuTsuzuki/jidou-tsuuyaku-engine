import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MeetingLogWriter, initMeetingFolder } from '../src/main/sessionLog'
import { parseEventLines, foldSegments } from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'

const seg = (id: string, text: string): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'en',
  text,
  isFinal: true,
  startMs: 0,
  endMs: 100
})

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('S35-1 会議フォルダの初期化', () => {
  let base: string
  beforeEach(() => (base = mkdtempSync(join(tmpdir(), 'jido-s35-'))))
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('フォルダとmeeting.jsonを作り、UUIDのmeetingIdを発番する', () => {
    const folder = initMeetingFolder(base, {
      stamp: 'meeting-20260816-120000',
      t0WallMs: 1_700_000_000_000,
      myLang: 'ja',
      meetingLang: 'en'
    })
    const meta = JSON.parse(readFileSync(join(folder.dir, 'meeting.json'), 'utf8'))
    expect(meta.formatVersion).toBe(1)
    expect(meta.meetingId).toMatch(/^[0-9a-f-]{36}$/)
    expect(meta.stamp).toBe('meeting-20260816-120000')
    expect(meta.t0WallMs).toBe(1_700_000_000_000)
    // 2会議で別UUID(stamp=IDの弱点解消の要)
    const folder2 = initMeetingFolder(base, {
      stamp: 'meeting-20260816-130000',
      t0WallMs: 1,
      myLang: 'ja',
      meetingLang: 'zh'
    })
    expect(folder2.meta.meetingId).not.toBe(meta.meetingId)
  })

  it('meeting.jsonはtmp+renameで原子的に置く(tmpを残さない)', () => {
    const folder = initMeetingFolder(base, {
      stamp: 'meeting-20260816-140000',
      t0WallMs: 1,
      myLang: 'ja',
      meetingLang: 'en'
    })
    expect(existsSync(join(folder.dir, 'meeting.json'))).toBe(true)
    expect(existsSync(join(folder.dir, 'meeting.json.tmp'))).toBe(false)
  })
})

describe('S35-5 MeetingLogWriter(非同期直列キュー+群flush)', () => {
  let base: string
  let file: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-s35w-'))
    file = join(base, 'segments.jsonl')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('群flush: 複数イベントが1回の追記でまとまり、seqは単調増加する', async () => {
    const w = new MeetingLogWriter(file, 20)
    w.logUpsert(seg('a', 'one'))
    w.logUpsert(seg('b', 'two'))
    expect(existsSync(file)).toBe(false) // ホットパスではまだfsに触れていない
    await delay(60)
    const { events, seqRegression } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(seqRegression).toBe(false)
  })

  it('close()は未flush分を書き切ってから解決する(終了シーケンスの保存保証)', async () => {
    const w = new MeetingLogWriter(file, 60_000) // flushタイマーは遠い未来
    w.logUpsert(seg('a', 'x'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events).toHaveLength(1)
  })

  it('同一idの補正追記→foldで最後が勝つ(実ファイル往復)', async () => {
    const w = new MeetingLogWriter(file, 10)
    w.logUpsert(seg('a', 'First sentence. Second sentence.'))
    w.logUpsert(seg('a', 'First sentence.(送出中断)'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    const { segments } = foldSegments(events)
    expect(segments).toHaveLength(1)
    expect(segments[0].text).toBe('First sentence.(送出中断)')
  })

  it('永続化していないidのremoveは書かない(partial専用idでログを汚さない)', async () => {
    const w = new MeetingLogWriter(file, 10)
    w.logRemove('never-persisted')
    w.logUpsert(seg('a', 'x'))
    w.logRemove('a')
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.kind)).toEqual(['upsert', 'remove'])
  })

  it('書き込み失敗でもclose()は解決する(永続化の失敗で会議を止めない)', async () => {
    const w = new MeetingLogWriter(join(base, 'no-such-dir', 'segments.jsonl'), 10)
    w.logUpsert(seg('a', 'x'))
    await expect(w.close()).resolves.toBeUndefined()
  })

  it('atは会議相対msで単調(注入クロックで検証)', async () => {
    let now = 5_000
    const w = new MeetingLogWriter(file, 10, () => now)
    now = 5_100
    w.logUpsert(seg('a', 'x'))
    now = 5_350
    w.logUpsert(seg('b', 'y'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.at)).toEqual([100, 350])
  })
})
