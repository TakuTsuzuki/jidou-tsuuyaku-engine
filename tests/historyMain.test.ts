// S35 Phase3: main/history.ts の両形式読み(実fs+electronモック)(docs/SPECS.md)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeEventLine, MEETING_LOG_VERSION } from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'

const electronMock = vi.hoisted(() => ({
  userDataDir: '', failTrashContaining: '', trashThenFailContaining: '',
  trashDelayMs: 0, activeTrashes: 0, maxActiveTrashes: 0,
  menuTemplates: [] as Array<Array<{ label?: string; enabled?: boolean; click?: () => void }>>
}))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  Menu: { buildFromTemplate: (template: Array<{ label?: string; enabled?: boolean }>) => {
    electronMock.menuTemplates.push(template)
    return { popup: () => {} }
  } },
  shell: {
    trashItem: async (path: string) => {
      electronMock.activeTrashes++
      electronMock.maxActiveTrashes = Math.max(electronMock.maxActiveTrashes, electronMock.activeTrashes)
      try {
        if (electronMock.trashDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, electronMock.trashDelayMs))
        }
        if (electronMock.failTrashContaining && path.includes(electronMock.failTrashContaining)) {
          throw new Error('injected trash failure')
        }
        const { rmSync } = require('node:fs') as typeof import('node:fs')
        rmSync(path, { recursive: true, force: true })
        if (electronMock.trashThenFailContaining && path.includes(electronMock.trashThenFailContaining)) {
          throw new Error('injected crash after trash effect')
        }
      } finally {
        electronMock.activeTrashes--
      }
    },
    showItemInFolder: () => {}
  }
}))

import { getHistorySession, listHistory, runHistoryBatch, showHistoryContextMenu, stampOfMeetingId } from '../src/main/history'

let operationSequence = 0
const operationId = (): string =>
  `00000000-0000-4000-8000-${String(++operationSequence).padStart(12, '0')}`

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
    electronMock.failTrashContaining = ''
    electronMock.trashThenFailContaining = ''
    electronMock.trashDelayMs = 0
    electronMock.activeTrashes = 0
    electronMock.maxActiveTrashes = 0
    electronMock.menuTemplates = []
    operationSequence = 0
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
    expect(data?.health).toEqual({ dropped: 0, seqRegression: false, metaBroken: false, finalization: null })
  })

  it('S5-3b: 閲覧用の minutesMd は根拠コメントを外し、保存ファイルの根拠は残す', () => {
    makeV2('meeting-20260816-120000')
    const path = join(electronMock.userDataDir, 'sessions', 'meeting-20260816-120000', 'minutes.md')
    writeFileSync(path, '## ✅ 決定事項\n- 来週リリース <!-- sources: me:g1:apple-4 -->\n', 'utf8')
    expect(getHistorySession('meeting-20260816-120000')?.minutesMd).toBe('## ✅ 決定事項\n- 来週リリース\n')
    expect(readFileSync(path, 'utf8')).toContain('<!-- sources: me:g1:apple-4 -->')
  })

  it('S74-4: meetingId から対応する stamp を逆引きし、未知 ID は無視する', () => {
    makeV2('meeting-20260816-120000')
    expect(stampOfMeetingId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')).toBe('meeting-20260816-120000')
    expect(stampOfMeetingId('ffffffff-ffff-ffff-ffff-ffffffffffff')).toBeNull()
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

  it('typed batchはunique current stampsだけを受理しactive/path payloadをeffect 0で拒否する', async () => {
    const active = 'meeting-20260816-120000'
    makeV2(active)
    await expect(runHistoryBatch({ operationId: operationId(), stamps: [active], action: { kind: 'trash-meetings' } }, active))
      .resolves.toMatchObject({ kind: 'rejected', code: 'active-meeting' })
    await expect(runHistoryBatch({ operationId: operationId(), stamps: [active, active], action: { kind: 'trash-meetings' } }, null))
      .resolves.toMatchObject({ kind: 'rejected', code: 'invalid-request' })
    await expect(runHistoryBatch({ operationId: operationId(), stamps: ['../etc'], path: '/tmp', action: { kind: 'trash-meetings' } }, null))
      .resolves.toMatchObject({ kind: 'rejected', code: 'invalid-request' })
    expect(existsSync(join(electronMock.userDataDir, 'sessions', active))).toBe(true)
  })

  it('batch録音削除はsystem Trashを使い、文字/議事録を残して再実行も成功する', async () => {
    const stamp = 'meeting-20260816-120000'
    makeV2(stamp, { withAudio: true, withMinutes: true })
    const command = { operationId: operationId(), stamps: [stamp], action: { kind: 'delete-recordings' as const } }
    await expect(runHistoryBatch(command, null)).resolves.toMatchObject({ kind: 'success' })
    expect(existsSync(join(electronMock.userDataDir, 'sessions', stamp, 'audio', 'remote.wav'))).toBe(false)
    expect(existsSync(join(electronMock.userDataDir, 'sessions', stamp, 'segments.jsonl'))).toBe(true)
    expect(existsSync(join(electronMock.userDataDir, 'sessions', stamp, 'minutes.md'))).toBe(true)
    await expect(runHistoryBatch(command, null)).resolves.toMatchObject({ kind: 'success' })
  })

  it('trash batchはmeetingごとのpartialを返し、全artifact成功後だけmetaを消してretryできる', async () => {
    const first = 'meeting-20260816-120000'
    const second = 'meeting-20260815-120000'
    makeV2(first)
    makeV2(second)
    writeFileSync(join(electronMock.userDataDir, 'history-meta.json'), JSON.stringify({
      folders: [], sessions: { [first]: { title: 'first' }, [second]: { title: 'second' } }
    }))
    electronMock.failTrashContaining = second
    const command = { operationId: operationId(), stamps: [first, second], action: { kind: 'trash-meetings' as const } }
    const partial = await runHistoryBatch(command, null)
    expect(partial).toMatchObject({ kind: 'partial', results: [
      { stamp: first, status: 'succeeded' }, { stamp: second, status: 'failed' }
    ] })
    const meta = JSON.parse(readFileSync(join(electronMock.userDataDir, 'history-meta.json'), 'utf8'))
    expect(meta.sessions[first]).toBeUndefined()
    expect(meta.sessions[second]).toBeDefined()
    expect(existsSync(join(electronMock.userDataDir, 'sessions', second))).toBe(true)

    electronMock.failTrashContaining = ''
    await expect(runHistoryBatch({ operationId: operationId(), stamps: [second], action: { kind: 'trash-meetings' } }, null))
      .resolves.toMatchObject({ kind: 'success' })
  })

  it('trash effect後・meta commit前のcrashで一覧sourceが消えても、durable admission journalで同一commandを再開できる', async () => {
    const stamp = 'meeting-20260814-120000'
    makeV2(stamp)
    writeFileSync(join(electronMock.userDataDir, 'history-meta.json'), JSON.stringify({
      folders: [], sessions: { [stamp]: { title: 'crash retry' } }
    }))
    const command = { operationId: operationId(), stamps: [stamp], action: { kind: 'trash-meetings' as const } }
    electronMock.trashThenFailContaining = stamp
    await expect(runHistoryBatch(command, null)).resolves.toMatchObject({ kind: 'failed' })
    expect(listHistory().entries).toHaveLength(0)

    electronMock.trashThenFailContaining = ''
    await expect(runHistoryBatch(command, null)).resolves.toMatchObject({
      kind: 'success', results: [{ stamp, status: 'succeeded' }]
    })
    const meta = JSON.parse(readFileSync(join(electronMock.userDataDir, 'history-meta.json'), 'utf8'))
    expect(meta.sessions[stamp]).toBeUndefined()
  })

  it('concurrent batch IPCも1つのmain-owned writerでjournal/effectを直列化する', async () => {
    const first = 'meeting-20260813-120000'
    const second = 'meeting-20260812-120000'
    makeV2(first)
    makeV2(second)
    electronMock.trashDelayMs = 10
    const [a, b] = await Promise.all([
      runHistoryBatch({ operationId: operationId(), stamps: [first], action: { kind: 'trash-meetings' } }, null),
      runHistoryBatch({ operationId: operationId(), stamps: [second], action: { kind: 'trash-meetings' } }, null)
    ])
    expect(a.kind).toBe('success')
    expect(b.kind).toBe('success')
    expect(electronMock.maxActiveTrashes).toBe(1)
    expect(JSON.parse(readFileSync(join(electronMock.userDataDir, 'history-batch-journal.json'), 'utf8')).operations)
      .toHaveLength(2)
  })

  it('operation ID is the sole idempotency identity: same ID retries, new A→B→A intents all execute', async () => {
    const stamp = 'meeting-20260811-120000'
    makeV2(stamp)
    writeFileSync(join(electronMock.userDataDir, 'history-meta.json'), JSON.stringify({
      folders: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      sessions: {}
    }))
    const firstA = {
      operationId: operationId(), stamps: [stamp],
      action: { kind: 'move-folder' as const, folderId: 'a' }
    }
    await expect(runHistoryBatch(firstA, null)).resolves.toMatchObject({ kind: 'success' })
    await expect(runHistoryBatch(firstA, null)).resolves.toMatchObject({ kind: 'success' })
    await expect(runHistoryBatch({
      operationId: operationId(), stamps: [stamp],
      action: { kind: 'move-folder', folderId: 'b' }
    }, null)).resolves.toMatchObject({ kind: 'success' })
    await expect(runHistoryBatch({
      operationId: operationId(), stamps: [stamp],
      action: { kind: 'move-folder', folderId: 'a' }
    }, null)).resolves.toMatchObject({ kind: 'success' })
    expect(listHistory().entries[0]?.folderId).toBe('a')

    await expect(runHistoryBatch({
      ...firstA,
      action: { kind: 'move-folder', folderId: 'b' }
    }, null)).resolves.toMatchObject({ kind: 'rejected', code: 'invalid-request' })
  })

  it('multi context menuは件数とexact batch actionsを持ち、renameを出さない', () => {
    const stamps = ['meeting-20260816-120000', 'meeting-20260815-120000']
    makeV2(stamps[0]); makeV2(stamps[1])
    void showHistoryContextMenu(null, { kind: 'sessions', stamps }, null)
    const labels = electronMock.menuTemplates.at(-1)?.map((item) => item.label).filter(Boolean)
    expect(labels).toEqual([
      '2件選択', 'フォルダへ移動', '録音のみ削除',
      '録音を自動削除から保護', '録音の保護を解除', '2件の会議をゴミ箱に入れる'
    ])
    expect(labels).not.toContain('名前を変更')
  })

  it('英語UIでは履歴のネイティブメニューも英語にする', () => {
    const stamps = ['meeting-20260816-120000', 'meeting-20260815-120000']
    makeV2(stamps[0]); makeV2(stamps[1])
    void showHistoryContextMenu(null, { kind: 'sessions', stamps, uiLanguage: 'en' }, null)
    const labels = electronMock.menuTemplates.at(-1)?.map((item) => item.label).filter(Boolean)
    expect(labels).toEqual([
      '2 selected', 'Move to folder', 'Delete audio only',
      'Protect audio from automatic deletion', 'Remove audio protection', 'Move 2 meetings to Trash'
    ])
  })

  it('single context destructive actionもtyped batchを通り、active/stale targetはmenu effect 0', async () => {
    const active = 'meeting-20260816-120000'
    const stale = 'meeting-20260815-120000'
    makeV2(active)
    await expect(showHistoryContextMenu(null, { kind: 'session', stamp: active }, active))
      .resolves.toEqual({ action: 'none' })
    await expect(showHistoryContextMenu(null, { kind: 'session', stamp: stale }, null))
      .resolves.toEqual({ action: 'none' })
    expect(electronMock.menuTemplates).toHaveLength(0)

    const menuResult = showHistoryContextMenu(null, { kind: 'session', stamp: active }, null)
    const trash = electronMock.menuTemplates.at(-1)?.find((item) => item.label === 'ゴミ箱へ入れる')
    expect(trash?.click).toBeTypeOf('function')
    trash!.click!()
    await expect(menuResult).resolves.toEqual({
      action: 'changed', batchResult: {
        kind: 'success', results: [{ stamp: active, status: 'succeeded' }]
      }
    })
    expect(existsSync(join(electronMock.userDataDir, 'sessions', active))).toBe(false)
    expect(readFileSync(join(electronMock.userDataDir, 'history-batch-journal.json'), 'utf8')).toContain(active)
  })
})
