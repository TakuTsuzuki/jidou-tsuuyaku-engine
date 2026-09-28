import { describe, expect, it } from 'vitest'
import {
  CALENDAR_MIN_DURATION_MS,
  CALENDAR_NOTES_MAX_CHARS,
  buildCalendarEntry,
  calendarWindow,
  companionTitle,
  composeCalendarNotes,
  fileUrl,
  pickMatchingEvent,
  truncateNotes,
  type OverlappingCalendarEvent
} from '../src/shared/calendarEntry'
import { metaSetCalendarEvent, EMPTY_HISTORY_META } from '../src/shared/history'

const T0 = Date.UTC(2026, 8, 21, 1, 0, 0) // 2026-09-21 10:00 JST
const MIN = 60_000

const event = (title: string, startMin: number, endMin: number, extra: Partial<OverlappingCalendarEvent> = {}): OverlappingCalendarEvent =>
  ({ title, startMs: T0 + startMin * MIN, endMs: T0 + endMin * MIN, calendar: 'Work', ...extra })

describe('S73-2 予定の時間帯(calendarWindow)', () => {
  it('開始〜停止をそのまま使い、極端に短い会議だけ最小長へ伸ばす', () => {
    expect(calendarWindow(T0, T0 + 45 * MIN)).toEqual({ startMs: T0, endMs: T0 + 45 * MIN })
    expect(calendarWindow(T0, T0 + 5_000)).toEqual({ startMs: T0, endMs: T0 + CALENDAR_MIN_DURATION_MS })
    expect(calendarWindow(T0, T0 - 1_000).endMs).toBe(T0 + CALENDAR_MIN_DURATION_MS)
  })
})

describe('S73-3 既存予定との一致(pickMatchingEvent)', () => {
  const meeting = { startMs: T0, endMs: T0 + 60 * MIN }

  it('最も長く重なる予定を選ぶ', () => {
    const picked = pickMatchingEvent(meeting, [event('立ち話', -30, 10), event('週次同期', 0, 60), event('次の会議', 55, 120)])
    expect(picked?.title).toBe('週次同期')
  })

  it('終日予定・空題名・重なりの小さい予定は同じ会議とみなさない', () => {
    expect(pickMatchingEvent(meeting, [event('休暇', 0, 24 * 60, { allDay: true })])).toBeNull()
    expect(pickMatchingEvent(meeting, [event('   ', 0, 60)])).toBeNull()
    // 15 分の予定が 5 分だけ重なる = 短い方(15 分)の 1/3 < 1/2
    expect(pickMatchingEvent(meeting, [event('別件', 55, 70)])).toBeNull()
    // 15 分の予定が 10 分重なる = 2/3 ≥ 1/2
    expect(pickMatchingEvent(meeting, [event('別件', 50, 65)])?.title).toBe('別件')
  })

  it('候補がなければ null', () => {
    expect(pickMatchingEvent(meeting, [])).toBeNull()
  })

  // S74-9: Google の「不在」予定は終日にできず 0:00〜24:00 の時間指定で届く(owner 2026-09-28 実地:
  // 同僚の「代休（9/23）」が会議の予定になり、題名・議事録・保存ファイル名に入った)
  it('12 時間以上の時間指定の予定は終日予定と同じく会議の予定とみなさない', () => {
    expect(pickMatchingEvent(meeting, [event('代休（9/23）', -10 * 60, 14 * 60)])).toBeNull()
    expect(pickMatchingEvent(meeting, [event('代休（9/23）', -10 * 60, 14 * 60), event('週次同期', 0, 60)])?.title).toBe('週次同期')
    // 半日に満たない長い会議(研修・ワークショップ)は従来どおり採る
    expect(pickMatchingEvent(meeting, [event('終日ワークショップ', -60, 8 * 60)])?.title).toBe('終日ワークショップ')
  })
})

describe('S73-3(v3) 題名(companionTitle)', () => {
  it('履歴の表示名だけを使い、未確定のときだけ印を付ける', () => {
    expect(companionTitle('2026-09-21 10:00 の会議', false, 'ja')).toBe('📝 2026-09-21 10:00 の会議 (未確定)')
    expect(companionTitle('2026-09-21 10:00 の会議', false, 'en')).toBe('📝 2026-09-21 10:00 の会議 (draft)')
    expect(companionTitle('2026-09-21 10:00 の会議', true, 'ja')).toBe('📝 2026-09-21 10:00 の会議')
  })
})

describe('S73-4 メモ本文(composeCalendarNotes)', () => {
  it('見出し・本文・ファイルの順で、上限内ならそのまま', () => {
    const notes = composeCalendarNotes('## 議題\n- 決定: 来週リリース', '/Users/x/sessions/meeting-1/minutes.md', 'ja')
    expect(notes).toBe('自動通訳くんの議事録\n\n## 議題\n- 決定: 来週リリース\n\n---\nファイル: /Users/x/sessions/meeting-1/minutes.md')
  })

  it('S5-3b: 保存済み本文の根拠コメント(<!-- sources: … -->)は予定のメモへ出さない', () => {
    const notes = composeCalendarNotes('## ✅ 決定事項\n- 来週リリース <!-- sources: me:g1:apple-4, remote:g1:apple-0 -->\n<!-- sources: remote:g1:apple-9 -->\n- 次の項目', null, 'ja')
    expect(notes).toBe('自動通訳くんの議事録\n\n## ✅ 決定事項\n- 来週リリース\n- 次の項目')
  })

  it('CORE-5: UI 言語 zh の見出しと省略文を使う', () => {
    const notes = composeCalendarNotes('## 议题\n- 决定：下周发布', null, 'zh-Hans')
    expect(notes.startsWith('自動通訳くん 会议纪要\n\n## 议题')).toBe(true)
    expect(notes).not.toContain('---')
  })

  it('上限を超える本文は切り詰め、省略した事実を書く', () => {
    const long = '議'.repeat(CALENDAR_NOTES_MAX_CHARS * 2)
    const notes = composeCalendarNotes(long, '/p/minutes.md', 'ja')
    expect(notes.length).toBeLessThanOrEqual(CALENDAR_NOTES_MAX_CHARS + 64)
    expect(notes).toContain('以降は省略。全文はファイルを参照')
    expect(notes.endsWith('ファイル: /p/minutes.md')).toBe(true)
  })

  it('切り詰めはサロゲートペアを割らない', () => {
    const text = 'a'.repeat(9) + '😀' // 😀 は UTF-16 で 2 単位。10 文字目で切ると前半だけ残る
    const cut = truncateNotes(text, 10)
    expect(cut.truncated).toBe(true)
    expect(cut.text).toBe('a'.repeat(9))
    expect(truncateNotes('short', 10)).toEqual({ text: 'short', truncated: false })
  })
})

describe('S73-4 ファイル URL(fileUrl)', () => {
  it('絶対パスだけを file:// にし、空白や日本語はエンコードする', () => {
    expect(fileUrl('/Users/taku/Library/Application Support/自動通訳くん/sessions/m/minutes.md'))
      .toBe('file:///Users/taku/Library/Application%20Support/%E8%87%AA%E5%8B%95%E9%80%9A%E8%A8%B3%E3%81%8F%E3%82%93/sessions/m/minutes.md')
    expect(fileUrl(null)).toBeNull()
    expect(fileUrl('relative/minutes.md')).toBeNull()
  })
})

describe('S73 ノート → 予定(buildCalendarEntry)', () => {
  it('S74-4: メモ先頭に3本のリンクを置き、URL 欄は jido:// にする', () => {
    const entry = buildCalendarEntry({
      meetingId: '123e4567-e89b-12d3-a456-426614174000',
      openerPort: 47831,
      historyTitle: '2026-09-21 10:00 の会議',
      confirmed: true,
      startMs: T0,
      endMs: T0 + 50 * MIN,
      minutes: '## 決定\n- A',
      minutesPath: '/p/minutes.md',
      language: 'en'
    })
    expect(entry).toEqual({
      title: '📝 2026-09-21 10:00 の会議',
      startMs: T0,
      endMs: T0 + 50 * MIN,
      notes: 'Open in 自動通訳くん: jido://note/123e4567-e89b-12d3-a456-426614174000\nOpen in browser: http://127.0.0.1:47831/note/123e4567-e89b-12d3-a456-426614174000\nFile: file:///p/minutes.md\n\nMinutes by 自動通訳くん\n\n## 決定\n- A',
      url: 'jido://note/123e4567-e89b-12d3-a456-426614174000'
    })
  })

  it('S74-4/CORE-5: zh-Hans でも同じ3本をメモ先頭に作る', () => {
    const entry = buildCalendarEntry({
      meetingId: '123e4567-e89b-12d3-a456-426614174000', openerPort: 47831,
      historyTitle: '周会', confirmed: true, startMs: T0, endMs: T0 + MIN,
      minutes: '## 决定', minutesPath: '/p/minutes.md', language: 'zh-Hans'
    })
    expect(entry.notes.split('\n').slice(0, 3)).toEqual([
      '在自動通訳くん中打开: jido://note/123e4567-e89b-12d3-a456-426614174000',
      '在浏览器中打开: http://127.0.0.1:47831/note/123e4567-e89b-12d3-a456-426614174000',
      '文件: file:///p/minutes.md'
    ])
  })
})

describe('S73-5 history-meta の予定 ID(metaSetCalendarEvent)', () => {
  it('表示名・フォルダを保ったまま予定 ID だけを持つ', () => {
    const meta = { ...EMPTY_HISTORY_META, sessions: { 'meeting-1': { title: '手動名', folderId: 'f1' } } }
    const next = metaSetCalendarEvent(meta, 'meeting-1', { eventId: 'ev-1', calendarId: 'cal-1' })
    expect(next.sessions['meeting-1']).toEqual({ title: '手動名', folderId: 'f1', calendarEvent: { eventId: 'ev-1', calendarId: 'cal-1' } })
    expect(metaSetCalendarEvent(next, 'meeting-2', { eventId: 'ev-2', calendarId: null }).sessions['meeting-2']).toEqual({ calendarEvent: { eventId: 'ev-2', calendarId: null } })
    expect(meta.sessions['meeting-1']).not.toHaveProperty('calendarEvent') // 入力は不変
  })
})
