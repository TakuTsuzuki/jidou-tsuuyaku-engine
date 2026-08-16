import { app, Menu, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
  parseTranscriptMarkdown,
  stampToDate,
  type HistoryEntry,
  type HistoryListData,
  type HistoryMeta,
  type HistorySessionData
} from '@shared/history'
import { foldMeetingSession } from '@shared/meetingLog'
import { pendingAutoTitleStamps } from '@shared/meetingTitle'
import { isAudioProtected, meetingAudioBytes, purgeMeetingAudio, setAudioProtected } from './retention'

/**
 * S26/S26-6: 会議履歴のアプリ内閲覧と整理(DESIGN-UI-COCKPIT-V2 §4)。
 * 正本は userData/{transcripts,minutes,recordings} のファイル。ユーザー編集メタ
 * (フォルダ分類・表示名)だけを userData/history-meta.json に持つ。
 * 削除はゴミ箱へ移動(shell.trashItem=可逆)。音声経路には一切触れない。
 */

const metaPath = (): string => join(app.getPath('userData'), 'history-meta.json')

function loadMeta(): HistoryMeta {
  try {
    if (existsSync(metaPath())) {
      const raw = JSON.parse(readFileSync(metaPath(), 'utf8')) as Partial<HistoryMeta>
      return {
        folders: Array.isArray(raw.folders) ? raw.folders : [],
        sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
        autoTitledAt: typeof raw.autoTitledAt === 'string' ? raw.autoTitledAt : undefined
      }
    }
  } catch {
    // 壊れていたら空から(会議データ本体は無傷)
  }
  return EMPTY_HISTORY_META
}

function saveMeta(meta: HistoryMeta): void {
  writeFileSync(metaPath(), JSON.stringify(meta, null, 2), 'utf8')
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * 履歴一覧+フォルダを返す(新しい順)。壊れたファイル名はスキップ。
 * S35 Phase3: 新形式(sessions/<stamp>/=segments.jsonlの存在で判定)と
 * 旧形式(transcripts/*.md=S26-3閲覧専用)の両方を走査し、同一stampは新形式が勝つ
 */
export function listHistory(): HistoryListData {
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
        title: m?.title || historyTitle('', started),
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
  return { folders: loadMeta().folders, entries: mergeHistoryEntries(v2, md) }
}

/**
 * 1セッションの閲覧データ。存在しなければnull。
 * S35 Phase3: 新形式(segments.jsonl畳み込み=言語・id・endMs保持)を優先し、
 * meeting.json破損はヘルスで報告しつつ閲覧を継続する。無ければ旧md逆パース(S26-3)
 */
export function getHistorySession(stamp: string): HistorySessionData | null {
  const started = stampToDate(stamp)
  if (!started) return null // パストラバーサル防止: stamp形式以外はファイルアクセスさせない
  const userData = app.getPath('userData')
  const m = loadMeta().sessions[stamp]
  const title = m?.title || historyTitle('', started)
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
      minutesMd: existsSync(minutesPath) ? readFileSync(minutesPath, 'utf8') : null,
      source: 'v2',
      health: folded.health
    }
  }

  const transcriptPath = join(userData, 'transcripts', `${stamp}.md`)
  if (!existsSync(transcriptPath)) return null
  return {
    stamp,
    title,
    segments: parseTranscriptMarkdown(readFileSync(transcriptPath, 'utf8')),
    minutesMd: existsSync(oldMinutesPath) ? readFileSync(oldMinutesPath, 'utf8') : null,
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
  const userData = app.getPath('userData')
  const targets = [
    join(userData, 'sessions', stamp),
    join(userData, 'transcripts', `${stamp}.md`),
    join(userData, 'minutes', `${stamp}.md`),
    ...list(join(userData, 'recordings'))
      .filter((r) => r.startsWith(stamp))
      .map((r) => join(userData, 'recordings', r))
  ].filter((p) => existsSync(p))
  for (const p of targets) await shell.trashItem(p)
  saveMeta(metaRemoveSession(loadMeta(), stamp))
}

export type HistoryMenuResult =
  | { action: 'none' }
  | { action: 'rename' }
  | { action: 'changed' }

/**
 * S26-6: macOS標準のコンテキストメニュー(右クリック)。
 * 会議: 名前を変更 / フォルダへ移動 / Finderで表示 /(S35-9: 録音を削除・自動削除から保護)/
 * ゴミ箱へ入れる。フォルダ: 名前を変更 / フォルダを削除(中の会議は「すべての会議」へ)。
 * リネームはネイティブメニューで文字入力できないため、renderer側のinline編集へ委譲する
 */
export function showHistoryContextMenu(
  window: BrowserWindow | null,
  target: { kind: 'session'; stamp: string } | { kind: 'folder'; id: string }
): Promise<HistoryMenuResult> {
  return new Promise((resolve) => {
    let resolved = false
    let pending = false // 非同期アクション(ゴミ箱移動)の完了待ちを閉じコールバックに潰させない
    const done = (r: HistoryMenuResult): void => {
      if (!resolved) {
        resolved = true
        resolve(r)
      }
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
              label: '録音を削除(文字と議事録は残す)',
              click: () => {
                pending = true
                void purgeMeetingAudio(sessionDir, (p) => shell.trashItem(p)).then(() =>
                  done({ action: 'changed' })
                )
              }
            },
            {
              // ③の保護印: 上限超過の自動削除から守る(S35-2 metaイベント)
              label: '録音を自動削除から保護',
              type: 'checkbox',
              checked: isAudioProtected(sessionDir),
              click: () => {
                setAudioProtected(sessionDir, !isAudioProtected(sessionDir))
                done({ action: 'changed' })
              }
            }
          ]
        : []
    const template: Electron.MenuItemConstructorOptions[] =
      target.kind === 'session'
        ? [
            { label: '名前を変更', click: () => done({ action: 'rename' }) },
            {
              label: 'フォルダへ移動',
              submenu: [
                {
                  label: 'すべての会議(未分類)',
                  click: () => {
                    saveMeta(metaAssignSession(loadMeta(), target.stamp, null))
                    done({ action: 'changed' })
                  }
                },
                { type: 'separator' },
                ...loadMeta().folders.map(
                  (f): Electron.MenuItemConstructorOptions => ({
                    label: f.name,
                    click: () => {
                      saveMeta(metaAssignSession(loadMeta(), target.stamp, f.id))
                      done({ action: 'changed' })
                    }
                  })
                )
              ]
            },
            {
              label: 'Finderで表示',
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
              label: 'ゴミ箱へ入れる',
              click: () => {
                pending = true
                void trashSession(target.stamp).then(() => done({ action: 'changed' }))
              }
            }
          ]
        : [
            { label: '名前を変更', click: () => done({ action: 'rename' }) },
            { type: 'separator' },
            {
              label: 'フォルダを削除(中の会議は残る)',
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
