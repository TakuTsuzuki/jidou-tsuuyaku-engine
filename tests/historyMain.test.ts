// S35 Phase3: main/history.ts の両形式読み(実fs+electronモック)(docs/SPECS.md)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeEventLine, MEETING_LOG_VERSION } from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'

const electronMock = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
  shell: { trashItem: async () => {}, showItemInFolder: () => {} }
}))

import { getHistorySession, listHistory } from '../src/main/history'

const seg = (id: string, text: string, startMs: number): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'zh', // CORE-5: 非既定ペア
  text,
  isFinal: true,
  startMs,
  endMs: startMs + 1000
})

const upsert = (seq: number, segment: TranscriptSegment): string =>
  encodeEventLine({ v: MEETING_LOG_VERSION, seq, at: seq * 100, kind: 'upsert', segment })

/** 新形式の会議フォルダを組み立てる */
const makeV2 = (
  stamp: string,
  opts: { brokenMeta?: boolean; withAudio?: boolean; withMinutes?: boolean } = {}
): void => {
  const dir = join(electronMock.userDataDir, 'sessions', stamp)
  mkdirSync(join(dir, 'audio'), { recursive: true })
  // 逆順で書く=イベント順そのままでは時系列にならない(表示整列の検証)
  writeFileSync(
    join(dir, 'segments.jsonl'),
    upsert(1, seg('b', '第二句', 5000)) + upsert(2, seg('a', '第一句', 1000)),
    'utf8'
  )
  writeFileSync(
    join(dir, 'meeting.json'),
    opts.brokenMeta
      ? '{"formatVersion": '
      : JSON.stringify({
          formatVersion: 1,
          meetingId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          stamp,
          t0WallMs: 1_700_000_000_000,
          myLang: 'ja',
          meetingLang: 'zh'
        }),
    'utf8'
  )
  if (opts.withAudio) writeFileSync(join(dir, 'audio', 'remote.wav'), Buffer.alloc(44), 'utf8')
  if (opts.withMinutes) writeFileSync(join(dir, 'minutes.md'), '## フォルダ側議事録\n', 'utf8')
}

/** 旧形式(transcripts/*.md)を組み立てる */
const makeMd = (stamp: string, body: string): void => {
  const dir = join(electronMock.userDataDir, 'transcripts')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${stamp}.md`), body, 'utf8')
}

describe('S35 Phase3 main/history: 両形式の一覧と閲覧', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'jido-hist-'))
  })
  afterEach(() => rmSync(electronMock.userDataDir, { recursive: true, force: true }))

  it('一覧は両形式を合流し、同一stampは新形式が勝つ(hasRecordingはaudio/*.wavで判定)', () => {
    makeV2('meeting-20260816-120000', { withAudio: true })
    makeMd('meeting-20260816-120000', '- **[00:00] S1**: dup\n') // 同一stamp(負けるべき)
    makeMd('meeting-20260815-110000', '- **[00:00] S1**: old\n')
    const { entries } = listHistory()
    expect(entries.map((e) => e.stamp)).toEqual([
      'meeting-20260816-120000',
      'meeting-20260815-110000'
    ])
    expect(entries[0].hasRecording).toBe(true)
    expect(entries[1].hasRecording).toBe(false)
  })

  it('新形式の閲覧: segmentsはstartMsで時系列整列し、言語(zh)を保持、health健全', () => {
    makeV2('meeting-20260816-120000', { withMinutes: true })
    const data = getHistorySession('meeting-20260816-120000')
    expect(data?.source).toBe('v2')
    expect(data?.segments.map((s) => s.id)).toEqual(['a', 'b']) // イベント順b,a→表示はstartMs順
    expect(data?.segments[0].lang).toBe('zh')
    expect(data?.minutesMd).toContain('フォルダ側議事録')
    expect(data?.health).toEqual({ dropped: 0, seqRegression: false, metaBroken: false })
  })

  it('meeting.json破損でもsegments.jsonlから閲覧でき、healthで破損を報告する', () => {
    makeV2('meeting-20260816-120000', { brokenMeta: true })
    const data = getHistorySession('meeting-20260816-120000')
    expect(data?.segments).toHaveLength(2)
    expect(data?.health?.metaBroken).toBe(true)
  })

  it('旧形式のみの会議はS26-3逆パースで閲覧する(閲覧専用の過去資産)', () => {
    makeMd('meeting-20260815-110000', '- **[00:12] S1**: legacy line\n')
    const data = getHistorySession('meeting-20260815-110000')
    expect(data?.source).toBe('md')
    expect(data?.segments.some((s) => s.text.includes('legacy line'))).toBe(true)
    expect(data?.health).toBeUndefined()
  })

  it('不正なstamp(パストラバーサル)はnull', () => {
    expect(getHistorySession('../etc')).toBeNull()
  })
})
