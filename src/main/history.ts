import { app, Menu, shell, type BrowserWindow } from 'electron'
import type { UiLanguage } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  EMPTY_HISTORY_META,
  historyTitle,
  mergeHistoryEntries,
  metaAssignSession,
  metaCreateFolder,
  metaDeleteFolder,
  metaRemoveSession,
  metaRenameFolder,
  metaRenameSession,
  metaSetCalendarEvent,
  metaSetCandidateEventId,
  metaSetConfirmedAt,
  metaClearConfirmedAt,
  metaSetLinkedEvent,
  parseTranscriptMarkdown,
  stampToDate,
  type HistoryEntry,
  type HistoryListData,
  type HistoryBatchCommand,
  type HistoryBatchItemResult,
  type HistoryBatchResult,
  type HistoryContextTarget,
  type HistoryMeta,
  type HistorySessionData
} from '@shared/history'
import type { LinkedEvent } from '@shared/minutesRecord'
import { foldMeetingSession } from '@shared/meetingLog'
import { createCalendarHelperRunner, deleteMeetingCalendarEvent, ensureAppCalendar } from './calendarSync'
import { loadSettings } from './settings'
import { pendingAutoTitleStamps } from '@shared/meetingTitle'
import { stripSourceComments } from '@shared/minutesV2/render'
import { isAudioProtected, meetingAudioBytes, purgeMeetingAudio, setAudioProtected } from './retention'
import { markNoteDeleted, runForNote } from './noteQueue'

/**
 * S26/S26-6: 会議履歴のアプリ内閲覧と整理(DESIGN-UI-COCKPIT-V2 §4)。
 * 正本は userData/{transcripts,minutes,recordings} のファイル。ユーザー編集メタ
 * (フォルダ分類・表示名)だけを userData/history-meta.json に持つ。
 * 削除はゴミ箱へ移動(shell.trashItem=可逆)。音声経路には一切触れない。
 */

const metaPath = (): string => join(app.getPath('userData'), 'history-meta.json')
const batchJournalPath = (): string => join(app.getPath('userData'), 'history-batch-journal.json')

/** Background derivatives belong to the source that existed before generation began. */
export function captureHistoryArtifactOwner(stamp: string): () => boolean {
  if (!stampToDate(stamp)) return () => false
  const userData = app.getPath('userData')
  const folder = join(userData, 'sessions', stamp)
  const source = existsSync(folder) ? folder : join(userData, 'transcripts', `${stamp}.md`)
  try {
    const original = statSync(source)
    return () => {
      try {
        const current = statSync(source)
        return current.dev === original.dev && current.ino === original.ino &&
          current.birthtimeMs === original.birthtimeMs
      } catch { return false }
    }
  } catch { return () => false }
}

function writeJsonDurable(path: string, value: unknown): void {
  const directory = dirname(path)
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  let file: number | null = null
  let directoryHandle: number | null = null
  try {
    mkdirSync(directory, { recursive: true })
    file = openSync(temporary, 'wx', 0o600)
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    fsyncSync(file)
    closeSync(file)
    file = null
    renameSync(temporary, path)
    directoryHandle = openSync(directory, 'r')
    fsyncSync(directoryHandle)
    closeSync(directoryHandle)
    directoryHandle = null
  } finally {
    if (file !== null) try { closeSync(file) } catch { /* already closed */ }
    if (directoryHandle !== null) try { closeSync(directoryHandle) } catch { /* already closed */ }
    try { unlinkSync(temporary) } catch { /* renamed or never created */ }
  }
}

function loadMeta(): HistoryMeta {
  try {
    if (existsSync(metaPath())) {
      const raw = JSON.parse(readFileSync(metaPath(), 'utf8')) as Partial<HistoryMeta>
      const sessions = Object.fromEntries(Object.entries(raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {}).map(([stamp, value]) => {
        const legacy = value as Record<string, unknown>
        const calendarEvent = legacy.calendarEvent && typeof legacy.calendarEvent === 'object'
          ? legacy.calendarEvent
          : typeof legacy.calendarEventId === 'string'
            ? { eventId: legacy.calendarEventId, calendarId: null }
            : undefined
        const candidateEventId = typeof legacy.candidateEventId === 'string'
          ? legacy.candidateEventId
          : typeof (legacy.candidateEvent as { eventId?: unknown } | undefined)?.eventId === 'string'
            ? (legacy.candidateEvent as { eventId: string }).eventId
            : undefined
        const { calendarEventId: _calendarEventId, candidateEvent: _candidateEvent, ...current } = legacy
        return [stamp, { ...current, calendarEvent, candidateEventId }]
      })) as HistoryMeta['sessions']
      return {
        folders: Array.isArray(raw.folders) ? raw.folders : [],
        sessions,
        autoTitledAt: typeof raw.autoTitledAt === 'string' ? raw.autoTitledAt : undefined
      }
    }
  } catch {
    // 壊れていたら空から(会議データ本体は無傷)
  }
  return EMPTY_HISTORY_META
}

function saveMeta(meta: HistoryMeta): void {
  writeJsonDurable(metaPath(), meta)
}

interface HistoryBatchJournalOperation {
  operationId: string
  command: HistoryBatchCommand
  results: Record<string, HistoryBatchItemResult>
  admittedAt: string
}

interface HistoryBatchJournal {
  version: 2
  operations: HistoryBatchJournalOperation[]
}

function loadBatchJournal(): HistoryBatchJournal | null {
  try {
    const value = JSON.parse(readFileSync(batchJournalPath(), 'utf8')) as {
      version?: number
      operations?: HistoryBatchJournalOperation[]
    }
    // v1 derived idempotency from command content. It cannot safely represent
    // A→B→A as three intents, so migrate to an empty v2 journal instead of
    // carrying false success receipts into the explicit-ID authority.
    if (value.version === 1) return { version: 2, operations: [] }
    if (value.version !== 2 || !Array.isArray(value.operations) || value.operations.length > 64) return null
    if (value.operations.some((operation) => !operation || typeof operation.operationId !== 'string' ||
      !operation.command || !Array.isArray(operation.command.stamps) ||
      typeof operation.results !== 'object' || operation.results === null)) return null
    return value as HistoryBatchJournal
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { version: 2, operations: [] }
      : null
  }
}

function saveBatchJournal(journal: HistoryBatchJournal): void {
  writeJsonDurable(batchJournalPath(), journal)
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** S73-7: 保存済み会議の stamp(カレンダーへの遡及書き込みの候補元) */
export function sessionStamps(): string[] {
  return list(join(app.getPath('userData'), 'sessions'))
}

/** S74-4: deep link の UUID を、実在する meeting.json の stamp にだけ解決する。 */
export function stampOfMeetingId(meetingId: string): string | null {
  const sessions = join(app.getPath('userData'), 'sessions')
  for (const stamp of list(sessions)) {
    try {
      const parsed = JSON.parse(readFileSync(join(sessions, stamp, 'meeting.json'), 'utf8')) as { meetingId?: unknown }
      if (parsed.meetingId === meetingId) return stamp
    } catch {
      // 壊れた会議は他の履歴の deep link 解決を止めない。
    }
  }
  return null
}

/**
 * 履歴一覧+フォルダを返す(新しい順)。壊れたファイル名はスキップ。
 * S35 Phase3: 新形式(sessions/<stamp>/=segments.jsonlの存在で判定)と
 * 旧形式(transcripts/*.md=S26-3閲覧専用)の両方を走査し、同一stampは新形式が勝つ
 */
export function listHistory(activeStamp: string | null = null, uiLanguage: UiLanguage = 'ja'): HistoryListData {
  const userData = app.getPath('userData')
  const meta = loadMeta()
  const minutesSet = new Set(list(join(userData, 'minutes')))
  const recordings = list(join(userData, 'recordings'))
  const entryOf = (stamp: string, hasMinutes: boolean, hasRecording: boolean): HistoryEntry[] => {
    const started = stampToDate(stamp)
    if (!started) return []
    const m = meta.sessions[stamp]
    return [
      {
        stamp,
        title: m?.title || historyTitle('', started, uiLanguage),
        startedAtMs: started.getTime(),
        hasMinutes,
        hasRecording,
        folderId: m?.folderId ?? null
      } satisfies HistoryEntry
    ]
  }
  const sessionsDir = join(userData, 'sessions')
  const v2 = list(sessionsDir)
    .filter((d) => existsSync(join(sessionsDir, d, 'segments.jsonl')))
    .flatMap((stamp) => {
      const dir = join(sessionsDir, stamp)
      const audioBytes = meetingAudioBytes(dir)
      return entryOf(
        stamp,
        minutesSet.has(`${stamp}.md`) || existsSync(join(dir, 'minutes.md')),
        audioBytes > 0
      ).map((e) => ({
        ...e,
        // S35-9①: サイズ表示と保護印(保護判定のsegments全読みは音声のある会議だけ)
        audioBytes,
        audioProtected: audioBytes > 0 ? isAudioProtected(dir) : false
      }))
    })
  const md = list(join(userData, 'transcripts'))
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => {
      const stamp = f.slice(0, -3)
      return entryOf(
        stamp,
        minutesSet.has(`${stamp}.md`),
        recordings.some((r) => r.startsWith(stamp))
      )
    })
  return {
    folders: loadMeta().folders,
    entries: mergeHistoryEntries(v2, md).filter((entry) => entry.stamp !== activeStamp)
  }
}

/** S5-3b: 閲覧とコピーに渡す本文。保存ファイルは根拠コメント(評価・試験の照合用)を持ったまま、表示用だけ外す */
function readMinutesForView(path: string): string | null {
  return existsSync(path) ? stripSourceComments(readFileSync(path, 'utf8')) : null
}

/**
 * 1セッションの閲覧データ。存在しなければnull。
 * S35 Phase3: 新形式(segments.jsonl畳み込み=言語・id・endMs保持)を優先し、
 * meeting.json破損はヘルスで報告しつつ閲覧を継続する。無ければ旧md逆パース(S26-3)
 */
export function getHistorySession(stamp: string, uiLanguage: UiLanguage = 'ja'): HistorySessionData | null {
  const started = stampToDate(stamp)
  if (!started) return null // パストラバーサル防止: stamp形式以外はファイルアクセスさせない
  const userData = app.getPath('userData')
  const m = loadMeta().sessions[stamp]
  const title = m?.title || historyTitle('', started, uiLanguage)
  const oldMinutesPath = join(userData, 'minutes', `${stamp}.md`)

  const sessionDir = join(userData, 'sessions', stamp)
  const segmentsPath = join(sessionDir, 'segments.jsonl')
  if (existsSync(segmentsPath)) {
    let metaText: string | null = null
    try {
      metaText = readFileSync(join(sessionDir, 'meeting.json'), 'utf8')
    } catch {
      // 欠落/読取失敗はfoldMeetingSessionがmetaBrokenとして報告する
    }
    const folded = foldMeetingSession(readFileSync(segmentsPath, 'utf8'), metaText)
    const folderMinutes = join(sessionDir, 'minutes.md')
    const minutesPath = existsSync(folderMinutes) ? folderMinutes : oldMinutesPath
    return {
      stamp,
      title,
      // イベント順=確定順のため、表示はstartMs(会議相対ms)で時系列に整列する
      segments: [...folded.segments].sort((a, b) => a.startMs - b.startMs),
      minutesMd: readMinutesForView(minutesPath),
      source: 'v2',
      health: folded.health,
      finalization: folded.health.finalization ?? undefined
    }
  }

  const transcriptPath = join(userData, 'transcripts', `${stamp}.md`)
  if (!existsSync(transcriptPath)) return null
  return {
    stamp,
    title,
    segments: parseTranscriptMarkdown(readFileSync(transcriptPath, 'utf8')),
    minutesMd: readMinutesForView(oldMinutesPath),
    source: 'md'
  }
}

/**
 * S31-4: 自動命名の結果を保存する。**すでに表示名があれば何もしない**
 * (ユーザーが付けた名前を後から来た自動生成で消さない)。
 * 戻り値は書き込んだかどうか
 */
export function setAutoTitle(stamp: string, title: string): boolean {
  const meta = loadMeta()
  if ((meta.sessions[stamp]?.title ?? '').trim()) return false
  saveMeta({
    ...meta,
    sessions: { ...meta.sessions, [stamp]: { ...meta.sessions[stamp], title, autoTitle: true } }
  })
  return true
}

/** S73: カレンダー予定 ID(無ければ null) */
export function calendarEventOf(stamp: string): { eventId: string; calendarId: string | null } | null {
  return loadMeta().sessions[stamp]?.calendarEvent ?? null
}

/** S73: カレンダー予定 ID を保存する */
export function setCalendarEvent(stamp: string, event: { eventId: string; calendarId: string | null }): void {
  saveMeta(metaSetCalendarEvent(loadMeta(), stamp, event))
}

/** S74-0: 開始時の予定候補を history-meta へ保存する。 */
export function setCandidateEventId(stamp: string, candidateEventId: string): void {
  saveMeta(metaSetCandidateEventId(loadMeta(), stamp, candidateEventId))
}

/** S74-3: 確定シートで選んだ紐付け先(新しい予定なら null、S78-3「紐付けない」なら 'none')。 */
export function setLinkedEvent(stamp: string, linkedEvent: LinkedEvent | 'none' | null): void {
  saveMeta(metaSetLinkedEvent(loadMeta(), stamp, linkedEvent))
}

export function linkedNoneOf(stamp: string): boolean {
  return loadMeta().sessions[stamp]?.linkedNone === true
}

export function candidateEventIdOf(stamp: string): string | null {
  return loadMeta().sessions[stamp]?.candidateEventId ?? null
}

export function linkedEventOf(stamp: string): LinkedEvent | null {
  return loadMeta().sessions[stamp]?.linkedEvent ?? null
}

export function confirmedAtOf(stamp: string): string | null {
  return loadMeta().sessions[stamp]?.confirmedAt ?? null
}

export function setConfirmedAt(stamp: string, confirmedAt: string): void {
  saveMeta(metaSetConfirmedAt(loadMeta(), stamp, confirmedAt))
}

export function clearConfirmedAt(stamp: string): void {
  saveMeta(metaClearConfirmedAt(loadMeta(), stamp))
}

/** 履歴一覧・閲覧と同じ表示名(手動/自動タイトル → 日時タイトル) */
export function historyDisplayTitle(stamp: string, uiLanguage: UiLanguage): string {
  const title = loadMeta().sessions[stamp]?.title
  if (title?.trim()) return title
  return historyTitle('', stampToDate(stamp) ?? new Date(), uiLanguage)
}

/**
 * S31-4: 自動命名で付けた表示名だけを消し、一括移行をやり直せる状態へ戻す。
 * 手動でリネームした会議(autoTitleフラグなし)には触れない
 */
export function clearAutoTitles(): number {
  const meta = loadMeta()
  let cleared = 0
  const sessions = Object.fromEntries(
    Object.entries(meta.sessions).map(([stamp, entry]) => {
      if (!entry.autoTitle) return [stamp, entry]
      cleared += 1
      const { title: _title, autoTitle: _auto, ...rest } = entry
      return [stamp, rest]
    })
  )
  saveMeta({ ...meta, sessions, autoTitledAt: undefined })
  return cleared
}

/** S31-4: 表示名が未設定の会議stamp(古い順)。一括移行の対象 */
export function untitledStamps(): string[] {
  const meta = loadMeta()
  return pendingAutoTitleStamps([...listHistory().entries].reverse(), meta)
}

/** S31-4: 一括移行を済ませたか(一度きりの処理であることの担保) */
export function autoTitleMigrationDone(): boolean {
  return !!loadMeta().autoTitledAt
}

/** S31-4: 一括移行の完了印(失敗が残っていても再走させない=恒常機能にしない) */
export function markAutoTitleMigrationDone(at: string): void {
  saveMeta({ ...loadMeta(), autoTitledAt: at })
}

/** S31-4: 一括移行で使う保存済み文字起こし(閲覧データからsegmentsだけ取り出す) */
export function transcriptOf(stamp: string): HistorySessionData['segments'] | null {
  return getHistorySession(stamp)?.segments ?? null
}

export function createFolder(name: string): void {
  saveMeta(metaCreateFolder(loadMeta(), randomUUID(), name))
}

/** S26-6: 名前変更のコミット(inline編集から)。kind別にメタへ反映 */
export function renameHistoryItem(kind: 'session' | 'folder', id: string, name: string): void {
  const meta = loadMeta()
  // S31-4: 手動で付け直した名前は自動命名の作り直し対象から外す
  if (kind === 'session' && meta.sessions[id]?.autoTitle) {
    meta.sessions[id] = { ...meta.sessions[id], autoTitle: undefined }
  }
  saveMeta(kind === 'folder' ? metaRenameFolder(meta, id, name) : metaRenameSession(meta, id, name))
}

/**
 * 会議の全成果物をゴミ箱へ移動しメタを掃除する。
 * S35-1: 新形式は会議フォルダ丸ごと(削除=フォルダ削除)。旧成果物も併せて片付ける
 */
async function trashSession(stamp: string): Promise<void> {
  if (!stampToDate(stamp)) return
  markNoteDeleted(stamp)
  const userData = app.getPath('userData')
  const targets = [
    join(userData, 'sessions', stamp),
    join(userData, 'transcripts', `${stamp}.md`),
    join(userData, 'minutes', `${stamp}.md`),
    ...list(join(userData, 'recordings'))
      .filter((r) => r.startsWith(stamp))
      .map((r) => join(userData, 'recordings', r))
  ]
  // Delete the source first. A derivative may finish while trashItem awaits;
  // check each fixed destination when reached so that late file is removed too.
  for (const p of targets) if (existsSync(p)) await shell.trashItem(p)
  const meta = loadMeta()
  const calendarEvent = meta.sessions[stamp]?.calendarEvent
  await runForNote(stamp, async () => {
    const latest = calendarEventOf(stamp) ?? calendarEvent
    if (latest) {
      try {
        const run = createCalendarHelperRunner()
        const settings = loadSettings({ deferOpenAiCredential: true })
        const calendarId = latest.calendarId ?? await ensureAppCalendar(run, settings)
        await deleteMeetingCalendarEvent(run, latest.eventId, calendarId)
      }
      catch (error) { console.warn(`[calendar] event cleanup failed: ${(error as Error).message}`) }
    }
    saveMeta(metaRemoveSession(loadMeta(), stamp))
  })
}

function parseBatchCommand(value: unknown): HistoryBatchCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const command = value as Partial<HistoryBatchCommand>
  if (typeof command.operationId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(command.operationId) ||
    !Array.isArray(command.stamps) || command.stamps.length === 0 ||
    command.stamps.length > 10_000 || command.stamps.some((stamp) => typeof stamp !== 'string') ||
    new Set(command.stamps).size !== command.stamps.length ||
    !command.action || typeof command.action !== 'object') return null
  const action = command.action as Partial<HistoryBatchCommand['action']>
  if (action.kind === 'move-folder' && (action.folderId === null || typeof action.folderId === 'string')) {
    return { operationId: command.operationId, stamps: [...command.stamps], action: { kind: 'move-folder', folderId: action.folderId } }
  }
  if (action.kind === 'delete-recordings') return { operationId: command.operationId, stamps: [...command.stamps], action: { kind: action.kind } }
  if (action.kind === 'trash-meetings') return { operationId: command.operationId, stamps: [...command.stamps], action: { kind: action.kind } }
  if (action.kind === 'set-audio-protected' && typeof action.protected === 'boolean') {
    return { operationId: command.operationId, stamps: [...command.stamps], action: { kind: action.kind, protected: action.protected } }
  }
  return null
}

let historyBatchTail: Promise<void> = Promise.resolve()

/** Q16/Q17: one main-owned writer serializes journal admission, effects, and per-item receipts. */
export function runHistoryBatch(value: unknown, activeStamp: string | null): Promise<HistoryBatchResult> {
  const result = historyBatchTail.then(
    () => runHistoryBatchExclusive(value, activeStamp),
    () => runHistoryBatchExclusive(value, activeStamp)
  )
  historyBatchTail = result.then(() => undefined, () => undefined)
  return result
}

async function runHistoryBatchExclusive(value: unknown, activeStamp: string | null): Promise<HistoryBatchResult> {
  const command = parseBatchCommand(value)
  if (!command || command.stamps.some((stamp) => !stampToDate(stamp))) {
    return { kind: 'rejected', code: 'invalid-request', results: [] }
  }
  if (activeStamp && command.stamps.includes(activeStamp)) {
    return { kind: 'rejected', code: 'active-meeting', results: [] }
  }
  const journal = loadBatchJournal()
  if (!journal) return { kind: 'rejected', code: 'invalid-request', results: [] }
  let operation = journal.operations.find((candidate) => candidate.operationId === command.operationId)
  const current = listHistory()
  if (operation && JSON.stringify(operation.command) !== JSON.stringify(command)) {
    return { kind: 'rejected', code: 'invalid-request', results: [] }
  }
  if (!operation) {
    const currentStamps = new Set(current.entries.map((entry) => entry.stamp))
    if (command.stamps.some((stamp) => !currentStamps.has(stamp))) {
      return { kind: 'rejected', code: 'not-current-history', results: [] }
    }
  }
  if (command.action.kind === 'move-folder') {
    const targetFolderId = command.action.folderId
    if (targetFolderId !== null && !current.folders.some((folder) => folder.id === targetFolderId)) {
      return { kind: 'rejected', code: 'folder-not-found', results: [] }
    }
  }

  if (!operation) {
    operation = { operationId: command.operationId, command, results: {}, admittedAt: new Date().toISOString() }
    journal.operations = [...journal.operations, operation].slice(-64)
    try { saveBatchJournal(journal) } catch {
      return { kind: 'rejected', code: 'invalid-request', results: [] }
    }
  }

  const results: HistoryBatchItemResult[] = []
  for (const stamp of command.stamps) {
    const previous = operation.results[stamp]
    if (previous?.status === 'succeeded') {
      results.push(previous)
      continue
    }
    try {
      const sessionDir = join(app.getPath('userData'), 'sessions', stamp)
      switch (command.action.kind) {
        case 'move-folder':
          saveMeta(metaAssignSession(loadMeta(), stamp, command.action.folderId))
          break
        case 'delete-recordings': {
          const outcome = existsSync(join(sessionDir, 'segments.jsonl'))
            ? await purgeMeetingAudio(sessionDir, (path) => shell.trashItem(path))
            : { failedPaths: [] as string[] }
          const legacy = list(join(app.getPath('userData'), 'recordings'))
            .filter((file) => file.startsWith(stamp))
          const legacySettled = await Promise.allSettled(
            legacy.map((file) => shell.trashItem(join(app.getPath('userData'), 'recordings', file)))
          )
          if (outcome.failedPaths.length > 0 || legacySettled.some((item) => item.status === 'rejected')) {
            throw new Error('audio-trash-partial')
          }
          break
        }
        case 'set-audio-protected':
          if (!existsSync(join(sessionDir, 'segments.jsonl'))) {
            const result = { stamp, status: 'failed', code: 'unsupported-legacy-format' } as const
            operation.results[stamp] = result
            saveBatchJournal(journal)
            results.push(result)
            continue
          }
          if (isAudioProtected(sessionDir) !== command.action.protected) {
            await setAudioProtected(sessionDir, command.action.protected)
          }
          break
        case 'trash-meetings':
          await trashSession(stamp)
          break
      }
      const result = { stamp, status: 'succeeded' } as const
      operation.results[stamp] = result
      saveBatchJournal(journal)
      results.push(result)
    } catch {
      const result = { stamp, status: 'failed', code: 'io-failed' } as const
      operation.results[stamp] = result
      try { saveBatchJournal(journal) } catch { /* pre-effect journal remains retryable */ }
      results.push(result)
    }
  }
  const succeeded = results.filter((result) => result.status === 'succeeded').length
  return {
    kind: succeeded === results.length ? 'success' : succeeded === 0 ? 'failed' : 'partial',
    results
  }
}

export type HistoryMenuResult =
  | { action: 'none' }
  | { action: 'rename' }
  | { action: 'changed'; batchResult?: HistoryBatchResult }

/**
 * S26-6: macOS標準のコンテキストメニュー(右クリック)。
 * 会議: 名前を変更 / フォルダへ移動 / Finderで表示 /(S35-9: 録音を削除・自動削除から保護)/
 * ゴミ箱へ入れる。フォルダ: 名前を変更 / フォルダを削除(中の会議は「すべての会議」へ)。
 * リネームはネイティブメニューで文字入力できないため、renderer側のinline編集へ委譲する
 */
export function showHistoryContextMenu(
  window: BrowserWindow | null,
  target: HistoryContextTarget & { uiLanguage?: UiLanguage },
  activeStamp: string | null = null
): Promise<HistoryMenuResult> {
  return new Promise((resolve) => {
    const t = uiText.bind(null, target.uiLanguage ?? 'ja')
    let resolved = false
    let pending = false // 非同期アクション(ゴミ箱移動)の完了待ちを閉じコールバックに潰させない
    const done = (r: HistoryMenuResult): void => {
      if (!resolved) {
        resolved = true
        resolve(r)
      }
    }
    const sessionStamps = target.kind === 'session'
      ? [target.stamp]
      : target.kind === 'sessions'
        ? target.stamps
        : []
    if (sessionStamps.length > 0) {
      const current = new Set(listHistory().entries.map((entry) => entry.stamp))
      if (new Set(sessionStamps).size !== sessionStamps.length ||
        sessionStamps.some((stamp) => !stampToDate(stamp) || !current.has(stamp) || stamp === activeStamp)) {
        done({ action: 'none' })
        return
      }
    }
    const run = (stamps: string[], action: HistoryBatchCommand['action']): void => {
      pending = true
      void runHistoryBatch({ operationId: randomUUID(), stamps, action }, activeStamp).then(
        (batchResult) => done({ action: 'changed', batchResult }),
        () => done({ action: 'none' })
      )
    }
    if (target.kind === 'sessions') {
      const stamps = target.stamps
      if (stamps.length < 2) {
        done({ action: 'none' })
        return
      }
      const menu = Menu.buildFromTemplate([
        { label: t("{0}件選択", "{0} selected", { 0: stamps.length }), enabled: false },
        {
          label: t('フォルダへ移動', 'Move to folder'),
          submenu: [
            { label: t('すべての会議（未分類）', 'All meetings (unfiled)'), click: () => run(stamps, { kind: 'move-folder', folderId: null }) },
            { type: 'separator' },
            ...loadMeta().folders.map((folder): Electron.MenuItemConstructorOptions => ({
              label: folder.name,
              click: () => run(stamps, { kind: 'move-folder', folderId: folder.id })
            }))
          ]
        },
        { label: t('録音のみ削除', 'Delete audio only'), click: () => run(stamps, { kind: 'delete-recordings' }) },
        { label: t('録音を自動削除から保護', 'Protect audio from automatic deletion'), click: () => run(stamps, { kind: 'set-audio-protected', protected: true }) },
        { label: t('録音の保護を解除', 'Remove audio protection'), click: () => run(stamps, { kind: 'set-audio-protected', protected: false }) },
        { type: 'separator' },
        { label: t("{0}件の会議をゴミ箱に入れる", "Move {0} meetings to Trash", { 0: stamps.length }), click: () => run(stamps, { kind: 'trash-meetings' }) }
      ])
      menu.popup({
        window: window ?? undefined,
        callback: () => setTimeout(() => !pending && done({ action: 'none' }), 50)
      })
      return
    }
    // S35-9: 保持ポリシーの手動操作(新形式で音声がある会議のみ出す)
    const sessionDir =
      target.kind === 'session' ? join(app.getPath('userData'), 'sessions', target.stamp) : ''
    const audioBytes = target.kind === 'session' ? meetingAudioBytes(sessionDir) : 0
    const retentionItems: Electron.MenuItemConstructorOptions[] =
      target.kind === 'session' && audioBytes > 0
        ? [
            { type: 'separator' },
            {
              // ②: 音声実体だけ削除(purgedイベント追記)。手動操作はゴミ箱=可逆(S26-6と同じ)
              label: t('録音を削除(文字と議事録は残す)', 'Delete audio (keep transcript and minutes)'),
              click: () => run([target.stamp], { kind: 'delete-recordings' })
            },
            {
              // ③の保護印: 上限超過の自動削除から守る(S35-2 metaイベント)
              label: t('録音を自動削除から保護', 'Protect audio from automatic deletion'),
              type: 'checkbox',
              checked: isAudioProtected(sessionDir),
              click: () => run([target.stamp], {
                kind: 'set-audio-protected', protected: !isAudioProtected(sessionDir)
              })
            }
          ]
        : []
    const template: Electron.MenuItemConstructorOptions[] =
      target.kind === 'session'
        ? [
            { label: t('名前を変更', 'Rename'), click: () => done({ action: 'rename' }) },
            {
              label: t('フォルダへ移動', 'Move to folder'),
              submenu: [
                {
                  label: t('すべての会議(未分類)', 'All meetings (unfiled)'),
                  click: () => run([target.stamp], { kind: 'move-folder', folderId: null })
                },
                { type: 'separator' },
                ...loadMeta().folders.map(
                  (f): Electron.MenuItemConstructorOptions => ({
                    label: f.name,
                    click: () => run([target.stamp], { kind: 'move-folder', folderId: f.id })
                  })
                )
              ]
            },
            {
              label: t('Finderで表示', 'Show in Finder'),
              click: () => {
                // S35 Phase3: 新形式は会議フォルダ(音声・ログ込み)を見せる
                const sessionDir = join(app.getPath('userData'), 'sessions', target.stamp)
                shell.showItemInFolder(
                  existsSync(sessionDir)
                    ? sessionDir
                    : join(app.getPath('userData'), 'transcripts', `${target.stamp}.md`)
                )
                done({ action: 'none' })
              }
            },
            ...retentionItems,
            { type: 'separator' },
            {
              label: t('ゴミ箱へ入れる', 'Move to Trash'),
              click: () => run([target.stamp], { kind: 'trash-meetings' })
            }
          ]
        : [
            { label: t('名前を変更', 'Rename'), click: () => done({ action: 'rename' }) },
            { type: 'separator' },
            {
              label: t('フォルダを削除(中の会議は残る)', 'Delete folder (keep meetings)'),
              click: () => {
                saveMeta(metaDeleteFolder(loadMeta(), target.id))
                done({ action: 'changed' })
              }
            }
          ]
    const menu = Menu.buildFromTemplate(template)
    menu.popup({
      window: window ?? undefined,
      // メニューを閉じた(項目未選択)時もPromiseを解決してrendererを待たせない
      callback: () => setTimeout(() => !pending && done({ action: 'none' }), 50)
    })
  })
}
