import { describe, expect, it } from 'vitest'
import { renderTranscriptMarkdown } from '../src/shared/transcriptMarkdown'
import {
  EMPTY_HISTORY_META,
  groupHistory,
  guessLang,
  historyTitle,
  metaAssignSession,
  metaCreateFolder,
  metaDeleteFolder,
  metaRenameFolder,
  metaRenameSession,
  metaRemoveSession,
  parseTranscriptMarkdown,
  stampToDate,
  type HistoryEntry
} from '../src/shared/history'
import type { TranscriptSegment } from '../src/shared/types'

const entry = (stamp: string): HistoryEntry => ({
  stamp,
  title: 'x',
  startedAtMs: stampToDate(stamp)!.getTime(),
  hasMinutes: false,
  hasRecording: false,
  folderId: null
})

describe('S20-1: stampToDate(meeting-YYYYMMDD-HHmmssの復元)', () => {
  it('S12のstamp形式をローカル時刻のDateへ復元する', () => {
    const d = stampToDate('meeting-20260810-093045')
    expect(d).not.toBeNull()
    expect(d!.getFullYear()).toBe(2026)
    expect(d!.getMonth()).toBe(7)
    expect(d!.getDate()).toBe(10)
    expect(d!.getHours()).toBe(9)
    expect(d!.getMinutes()).toBe(30)
    expect(d!.getSeconds()).toBe(45)
  })

  it('不正な形式はnull(壊れたファイル名で一覧を落とさない)', () => {
    expect(stampToDate('meeting-2026-bad')).toBeNull()
    expect(stampToDate('foo')).toBeNull()
    expect(stampToDate('meeting-20261301-000000')).toBeNull() // 13月
  })
})

describe('S20-1: historyTitle(タイトルのカスケード)', () => {
  it('ブリーフの議題があればそれを使う', () => {
    expect(historyTitle('Q3ロードマップ', new Date(2026, 7, 10, 9, 30))).toBe('Q3ロードマップ')
  })
  it('議題が無ければ日時から生成する', () => {
    expect(historyTitle('', new Date(2026, 7, 10, 9, 30))).toBe('8/10 09:30 の会議')
  })
})

describe('S20-2: groupHistory(今日/昨日/過去7日/それ以前)', () => {
  it('日付境界でグルーピングし、各グループ内は新しい順', () => {
    const now = new Date(2026, 7, 10, 12, 0).getTime()
    const groups = groupHistory(
      [
        entry('meeting-20260810-090000'), // 今日
        entry('meeting-20260810-110000'), // 今日(より新しい)
        entry('meeting-20260809-233000'), // 昨日
        entry('meeting-20260804-100000'), // 過去7日
        entry('meeting-20260701-100000') // それ以前
      ],
      now
    )
    expect(groups.map((g) => g.label)).toEqual(['今日', '昨日', '過去7日', 'それ以前'])
    expect(groups[0].entries.map((e) => e.stamp)).toEqual([
      'meeting-20260810-110000',
      'meeting-20260810-090000'
    ])
    expect(groups[1].entries).toHaveLength(1)
    expect(groups[2].entries[0].stamp).toBe('meeting-20260804-100000')
    expect(groups[3].entries[0].stamp).toBe('meeting-20260701-100000')
  })

  it('空グループは出力しない', () => {
    const now = new Date(2026, 7, 10, 12, 0).getTime()
    const groups = groupHistory([entry('meeting-20260701-100000')], now)
    expect(groups.map((g) => g.label)).toEqual(['それ以前'])
  })
})

describe('S20-3: parseTranscriptMarkdown(既存保存形式の逆パース)', () => {
  it('renderTranscriptMarkdownとのラウンドトリップ(話者・時刻・原文・訳を保持)', () => {
    const segments: TranscriptSegment[] = [
      {
        id: 'a',
        speaker: 'S1',
        lang: 'en',
        text: 'Hello, this is a test.',
        translations: { ja: 'こんにちは、これはテストです。' },
        isFinal: true,
        startMs: 65_000
      },
      {
        id: 'b',
        speaker: 'me',
        lang: 'ja',
        text: 'では見積もりの話をしましょう。',
        translations: { en: "Let's talk about the quote.", zh: '那我们谈谈报价吧。' },
        isFinal: true,
        startMs: 120_000
      }
    ]
    const parsed = parseTranscriptMarkdown(renderTranscriptMarkdown(segments))
    expect(parsed).toHaveLength(2)
    expect(parsed[0].speaker).toBe('S1')
    expect(parsed[0].startMs).toBe(65_000)
    expect(parsed[0].text).toBe('Hello, this is a test.')
    expect(parsed[0].translations?.ja).toBe('こんにちは、これはテストです。')
    expect(parsed[0].isFinal).toBe(true)
    expect(parsed[1].speaker).toBe('me')
    expect(parsed[1].translations?.en).toBe("Let's talk about the quote.")
    // R23: 非既定ペア(zh)の訳もラウンドトリップする
    expect(parsed[1].translations?.zh).toBe('那我们谈谈报价吧。')
  })

  it('原文に「: 」が含まれても壊れない', () => {
    const md = '- **[00:10] S1**: Note: this has a colon.'
    const parsed = parseTranscriptMarkdown(md)
    expect(parsed[0].text).toBe('Note: this has a colon.')
  })

  it('未知の行・未知の訳ラベルは無視する(前方互換)', () => {
    const md = [
      '# 見出し',
      '- **[00:05] S2**: text',
      '  - Français: ignoré',
      '  - 日本語: 訳文',
      'ただの段落'
    ].join('\n')
    const parsed = parseTranscriptMarkdown(md)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].translations).toEqual({ ja: '訳文' })
  })

  it('60分超の時刻(MM>59表記)をパースできる', () => {
    const parsed = parseTranscriptMarkdown('- **[75:04] S1**: long meeting')
    expect(parsed[0].startMs).toBe((75 * 60 + 4) * 1000)
  })
})

describe('S20-3: guessLang(閲覧表示用の言語ヒューリスティック)', () => {
  it('かな→ja / CJK漢字のみ→zh / それ以外→en', () => {
    expect(guessLang('こんにちは世界')).toBe('ja')
    expect(guessLang('那我们谈谈报价吧')).toBe('zh')
    expect(guessLang('Hello world')).toBe('en')
  })
})

describe('S20-6: 履歴メタ操作(フォルダ・表示名。純関数)', () => {
  it('フォルダの作成・リネーム・削除(削除時は所属会議を未分類へ戻す=データ非破壊)', () => {
    let meta = metaCreateFolder(EMPTY_HISTORY_META, 'f1', ' 商談 ')
    expect(meta.folders).toEqual([{ id: 'f1', name: '商談' }])
    meta = metaAssignSession(meta, 'meeting-20260810-090000', 'f1')
    meta = metaRenameFolder(meta, 'f1', '顧客商談')
    expect(meta.folders[0].name).toBe('顧客商談')
    meta = metaDeleteFolder(meta, 'f1')
    expect(meta.folders).toEqual([])
    expect(meta.sessions['meeting-20260810-090000'].folderId).toBeUndefined()
  })

  it('空名のフォルダ作成・リネームは無視する', () => {
    expect(metaCreateFolder(EMPTY_HISTORY_META, 'f1', '  ')).toBe(EMPTY_HISTORY_META)
    const meta = metaCreateFolder(EMPTY_HISTORY_META, 'f1', 'a')
    expect(metaRenameFolder(meta, 'f1', '')).toBe(meta)
  })

  it('会議の表示名変更(空文字で日時タイトルへ戻す)とフォルダ移動・削除掃除', () => {
    let meta = metaRenameSession(EMPTY_HISTORY_META, 's1', 'Q3計画レビュー')
    expect(meta.sessions['s1'].title).toBe('Q3計画レビュー')
    meta = metaRenameSession(meta, 's1', '')
    expect(meta.sessions['s1'].title).toBeUndefined()
    meta = metaAssignSession(meta, 's1', 'f9')
    meta = metaAssignSession(meta, 's1', null)
    expect(meta.sessions['s1'].folderId).toBeUndefined()
    meta = metaRemoveSession(meta, 's1')
    expect(meta.sessions['s1']).toBeUndefined()
  })
})
