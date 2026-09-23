import { usePricingModel } from '../billing/PricingModelProvider'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  groupHistory,
  historyTimeLabel,
  historyGroupText,
  type HistoryBatchAction,
  type HistoryContextTarget,
  type HistoryFolder,
  type HistoryEntry
} from '@shared/history'
import { formatAudioBytes } from '@shared/retention'
import {
  EMPTY_HISTORY_SELECTION,
  clickHistorySelection,
  moveHistoryFocus,
  reconcileHistorySelection,
  rightClickHistorySelection,
  selectAllVisibleHistory,
  type HistorySelectionState
} from '../historySelection'
import {
  ComposeIcon,
  EllipsisIcon,
  FolderIcon,
  NewFolderIcon,
  SidebarLeftIcon
} from './icons'
import { useUiLanguage } from '../language/UiLanguageProvider'

/** inline編集(名前を変更)の対象 */
type Editing = { kind: 'session' | 'folder'; id: string; draft: string } | null

/**
 * S26/S26-6: 履歴サイドバー(メモ.app型、DESIGN-UI-COCKPIT-V2 §2.1)。
 * 上段=フォルダ(すべての会議+ユーザーフォルダ)、下段=選択フォルダ内の会議
 * (今日/昨日/過去7日/それ以前でグルーピング)。
 * 右クリック=ネイティブコンテキストメニュー(main)、ダブルクリック=名前を変更
 * (macOS標準の操作パターン)。共有セーフモード(S22)中はAppごと非表示。
 */
export function HistorySidebar({
  folders,
  entries,
  selectedStamp,
  listening,
  recording,
  liveBadge,
  onSelect,
  onSelectLive,
  onChanged,
  onNewThread,
  onHide,
  onPowerUp,
  renderAccountEntry
}: {
  folders: HistoryFolder[]
  entries: HistoryEntry[]
  /** 閲覧中セッションのstamp(null=ライブ表示中) */
  selectedStamp: string | null
  listening: boolean
  /** S47: 録音オプトイン中か(既定オフ。ラベルを「録音中/文字起こし中」で使い分ける) */
  recording: boolean
  /** Owner 2026-09-13 door B: the sidebar foot carries the plan label and 「パワーアップ」 (coming soon). */
  onPowerUp?: () => void
  /** S37-A1: Commercial puts the account entry (avatar + plan label) where the plan label sits. */
  renderAccountEntry?: (plan: { label: string; beta: boolean }) => React.ReactNode
  /** 閲覧モード中に届いたライブ新着件数(0=非表示) */
  liveBadge: number
  onSelect: (stamp: string) => void
  onSelectLive: () => void
  /** フォルダ作成・リネーム・移動・削除の後の再読込 */
  onChanged: () => void
  /** S26-8/S72-6: 新しいノートの直接操作。メモ.appの新規ノートと同位置 */
  onNewThread: () => void
  /**
   * サイドバーを閉じる(macOS原則: 閉じるトグルは折りたたみ対象自身のツールバー内。
   * ヘッダー側に出るのは閉じた後=再表示手段が必要な時だけ)
   */
  onHide: () => void
}): React.JSX.Element {
  const { text: t, language: uiLanguage } = useUiLanguage()
  const { sidebarFoot } = usePricingModel()
  const [query, setQuery] = useState('')
  /** null=すべての会議 */
  const [folderId, setFolderId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const [selection, setSelection] = useState<HistorySelectionState>(EMPTY_HISTORY_SELECTION)
  const [moveFolderId, setMoveFolderId] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMessage, setBatchMessage] = useState('')
  const editInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    editInput.current?.focus()
    editInput.current?.select()
  }, [editing?.id])

  // 選択中フォルダが削除されたら「すべての会議」へ戻す
  useEffect(() => {
    if (folderId && !folders.some((f) => f.id === folderId)) setFolderId(null)
  }, [folders, folderId])

  const visibleEntries = useMemo(() => {
    const inFolder = folderId ? entries.filter((e) => e.folderId === folderId) : entries
    const q = query.trim().toLowerCase()
    return q ? inFolder.filter((e) => e.title.toLowerCase().includes(q)) : inFolder
  }, [entries, folderId, query])
  const visibleStamps = useMemo(() => visibleEntries.map((entry) => entry.stamp), [visibleEntries])
  const groups = useMemo(() => groupHistory(visibleEntries, Date.now()), [visibleEntries])

  useEffect(() => {
    setSelection((current) => reconcileHistorySelection(current, visibleStamps))
  }, [visibleStamps])

  const applySelection = (next: HistorySelectionState): void => {
    setSelection(next)
    if (next.focusedStamp) onSelect(next.focusedStamp)
    else onSelectLive()
  }

  const selectedInVisibleOrder = (): string[] =>
    visibleStamps.filter((stamp) => selection.selectedStamps.has(stamp))

  const runBatch = async (action: HistoryBatchAction): Promise<void> => {
    const stamps = selectedInVisibleOrder()
    if (stamps.length === 0 || batchBusy) return
    setBatchBusy(true)
    setBatchMessage('')
    try {
      const result = await window.cockpit?.historyBatch?.({
        operationId: crypto.randomUUID(),
        stamps,
        action
      })
      if (!result || result.kind === 'rejected') {
        setBatchMessage(t('操作できませんでした。履歴を更新して再試行してください。', 'Could not complete the action. Refresh history and try again.'))
        onChanged()
        return
      }
      const failed = new Set(
        result.results.filter((item) => item.status === 'failed').map((item) => item.stamp)
      )
      const next = reconcileHistorySelection(
        {
          selectedStamps: failed,
          focusedStamp: visibleStamps.find((stamp) => failed.has(stamp)) ?? null,
          rangeAnchor: visibleStamps.find((stamp) => failed.has(stamp)) ?? null
        },
        visibleStamps
      )
      applySelection(next)
      setBatchMessage(
        result.kind === 'success'
          ? t("{0}件の操作が完了しました", "{0} actions completed", { 0: result.results.length })
          : t("{0}件完了、{1}件は未完了です。未完了の会議を選択したままにしました", "{0} completed; {1} did not. Unfinished meetings remain selected.", { 0: result.results.length - failed.size, 1: failed.size })
      )
      onChanged()
    } finally {
      setBatchBusy(false)
    }
  }

  const handleHistoryKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return
    if (event.metaKey && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      applySelection(event.shiftKey ? EMPTY_HISTORY_SELECTION : selectAllVisibleHistory(visibleStamps))
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      applySelection(EMPTY_HISTORY_SELECTION)
      return
    }
    if (event.metaKey && event.key === 'Backspace') {
      event.preventDefault()
      void runBatch({ kind: 'trash-meetings' })
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      applySelection(moveHistoryFocus(selection, visibleStamps, event.key === 'ArrowUp' ? -1 : 1, event.shiftKey))
    }
  }

  const commitEdit = (): void => {
    if (!editing) return
    void window.cockpit
      ?.historyRename?.(editing.kind, editing.id, editing.draft)
      .then(() => onChanged())
    setEditing(null)
  }

  const openMenu = (
    target: HistoryContextTarget
  ): void => {
    void window.cockpit?.historyContextMenu?.({ ...target, uiLanguage }).then((r) => {
      if (!r) return
      if (r.action === 'changed') {
        if (r.batchResult && r.batchResult.kind !== 'rejected') {
          const failed = new Set(
            r.batchResult.results.filter((item) => item.status === 'failed').map((item) => item.stamp)
          )
          applySelection(reconcileHistorySelection({
            selectedStamps: failed,
            focusedStamp: visibleStamps.find((stamp) => failed.has(stamp)) ?? null,
            rangeAnchor: visibleStamps.find((stamp) => failed.has(stamp)) ?? null
          }, visibleStamps))
          setBatchMessage(r.batchResult.kind === 'success'
            ? t("{0}件の操作が完了しました", "{0} actions completed", { 0: r.batchResult.results.length })
            : t("{0}件完了、{1}件は未完了です。未完了の会議を選択したままにしました", "{0} completed; {1} did not. Unfinished meetings remain selected.", { 0: r.batchResult.results.length - failed.size, 1: failed.size }))
        } else if (r.batchResult?.kind === 'rejected') {
          setBatchMessage(t('操作できませんでした。履歴を更新して再試行してください。', 'Could not complete the action. Refresh history and try again.'))
        }
        onChanged()
      }
      if (r.action === 'rename') {
        if (target.kind === 'sessions') return
        const id = target.kind === 'session' ? target.stamp : target.id
        const current =
          target.kind === 'session'
            ? (entries.find((e) => e.stamp === id)?.title ?? '')
            : (folders.find((f) => f.id === id)?.name ?? '')
        setEditing({ kind: target.kind, id, draft: current })
      }
    })
  }

  const renameField = (kind: 'session' | 'folder', id: string): React.JSX.Element | null =>
    editing && editing.kind === kind && editing.id === id ? (
      <input
        ref={editInput}
        className="rename-input"
        value={editing.draft}
        onChange={(e) => setEditing({ ...editing, draft: e.target.value })}
        onBlur={commitEdit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitEdit()
          if (e.key === 'Escape') setEditing(null)
        }}
        onClick={(e) => e.stopPropagation()}
      />
    ) : null

  const createFolder = (): void => {
    void window.cockpit?.historyCreateFolder?.(t('新規フォルダ', 'New Folder')).then(() => onChanged())
  }

  const folderCount = (id: string): number => entries.filter((e) => e.folderId === id).length

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <button
          className="icon-btn"
          title={t('新しいノート（現在のノートを閉じて、次の開始から新しいノートに記録）', 'New note (close the current note; the next start records into a new note)')}
          onClick={onNewThread}
        >
          <ComposeIcon />
        </button>
        <button className="icon-btn" title={t('新規フォルダ', 'New folder')} onClick={createFolder}>
          <NewFolderIcon />
        </button>
        <input
          className="sidebar-search"
          type="search"
          placeholder={t('検索', 'Search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="icon-btn" title={t('サイドバーを非表示', 'Hide sidebar')} onClick={onHide}>
          <SidebarLeftIcon />
        </button>
      </div>
      <div
        className="sidebar-list"
        role="listbox"
        aria-label={t('会議履歴', 'Meeting history')}
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={handleHistoryKey}
      >
        {/* フォルダ節(メモ.app型)。「すべての会議」は常設の仮想フォルダ */}
        <div className="group-label">{t('フォルダ', 'Folders')}</div>
        <button
          className={`folder-row ${folderId === null ? 'selected' : ''}`}
          onClick={() => setFolderId(null)}
        >
          <span className="folder-icon">
            <FolderIcon />
          </span>
          <span className="session-title">{t('すべての会議', 'All meetings')}</span>
          <span className="folder-count">{entries.length}</span>
        </button>
        {folders.map((f) => (
          <button
            key={f.id}
            className={`folder-row ${folderId === f.id ? 'selected' : ''}`}
            onClick={() => setFolderId(f.id)}
            onDoubleClick={() => setEditing({ kind: 'folder', id: f.id, draft: f.name })}
            onContextMenu={(e) => {
              e.preventDefault()
              openMenu({ kind: 'folder', id: f.id })
            }}
          >
            <span className="folder-icon">
              <FolderIcon />
            </span>
            {renameField('folder', f.id) ?? <span className="session-title">{f.name}</span>}
            <span className="folder-count">{folderCount(f.id)}</span>
            {/* S26-8: 右クリックと同一メニューへの左クリック経路(ホバー露出) */}
            <span
              className="row-menu icon-btn"
              role="button"
              title={t('フォルダの操作（名前を変更・削除）', 'Folder actions (rename or delete)')}
              onClick={(ev) => {
                ev.stopPropagation()
                openMenu({ kind: 'folder', id: f.id })
              }}
            >
              <EllipsisIcon />
            </span>
          </button>
        ))}

        {/* 会議リスト(選択フォルダ内・日付グルーピング) */}
        <button
          className={`session-row live-row ${selectedStamp === null ? 'active' : ''}`}
          onClick={() => {
            setSelection(EMPTY_HISTORY_SELECTION)
            onSelectLive()
          }}
        >
          <span className="session-title">
            {/* S47: 録音は既定オフ。オプトイン中だけ「録音中」を出し、通常は文字起こし中 */}
            {listening
              ? recording
                ? t('● 現在の会議（録音中）', '● Current meeting (recording)')
                : t('● 現在の会議（文字起こし中）', '● Current meeting (transcribing)')
              : t('現在のノート', 'Current note')}
          </span>
          {liveBadge > 0 && <span className="live-badge">{liveBadge}</span>}
        </button>
        {selection.selectedStamps.size > 0 && (
          <div className="history-batch-bar" aria-label={t('選択した会議の一括操作', 'Actions for selected meetings')}>
            <strong>{t("{0}件選択", "{0} selected", { 0: selection.selectedStamps.size })}</strong>
            <select
              aria-label={t('移動先フォルダ', 'Destination folder')}
              value={moveFolderId}
              disabled={batchBusy}
              onChange={(event) => setMoveFolderId(event.target.value)}
            >
              <option value="">{t('すべての会議（未分類）', 'All meetings (unfiled)')}</option>
              {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
            <button disabled={batchBusy} onClick={() => void runBatch({ kind: 'move-folder', folderId: moveFolderId || null })}>{t('フォルダへ移動', 'Move to folder')}</button>
            <button disabled={batchBusy} onClick={() => void runBatch({ kind: 'delete-recordings' })}>{t('録音のみ削除', 'Delete recordings only')}</button>
            <button disabled={batchBusy} onClick={() => void runBatch({ kind: 'set-audio-protected', protected: true })}>{t('保護', 'Protect')}</button>
            <button disabled={batchBusy} onClick={() => void runBatch({ kind: 'set-audio-protected', protected: false })}>{t('保護を解除', 'Remove protection')}</button>
            <button disabled={batchBusy} onClick={() => void runBatch({ kind: 'trash-meetings' })}>{t('ゴミ箱へ入れる', 'Move to Trash')}</button>
          </div>
        )}
        {batchMessage && <p className="history-batch-message" role="status">{batchMessage}</p>}
        {groups.map((g) => (
          <div key={g.label} className="session-group">
            <div className="group-label">{historyGroupText(g.label, uiLanguage)}</div>
            {g.entries.map((e) => (
              <button
                key={e.stamp}
                role="option"
                aria-selected={selection.selectedStamps.has(e.stamp)}
                className={`session-row ${selectedStamp === e.stamp ? 'active' : ''} ${selection.selectedStamps.has(e.stamp) ? 'selected' : ''}`}
                title={`${e.title}(${historyTimeLabel(e.startedAtMs, uiLanguage)})`}
                onClick={(event) => applySelection(clickHistorySelection(selection, e.stamp, visibleStamps, {
                  meta: event.metaKey,
                  shift: event.shiftKey
                }))}
                onDoubleClick={() => {
                  if (selection.selectedStamps.size <= 1) {
                    setEditing({ kind: 'session', id: e.stamp, draft: e.title })
                  }
                }}
                onContextMenu={(ev) => {
                  ev.preventDefault()
                  const next = rightClickHistorySelection(selection, e.stamp, visibleStamps)
                  applySelection(next)
                  if (next.selectedStamps.size === 1) openMenu({ kind: 'session', stamp: e.stamp })
                  else openMenu({ kind: 'sessions', stamps: visibleStamps.filter((stamp) => next.selectedStamps.has(stamp)) })
                }}
              >
                {renameField('session', e.stamp) ?? (
                  <>
                    <span className="session-title">{e.title}</span>
                    {/* S31-4: 内容から付いたタイトルが主、日時は添える側(グレー) */}
                    <span className="session-meta">
                      {historyTimeLabel(e.startedAtMs, uiLanguage)}
                      {/* S35-9①: 音声容量。🔒=自動削除から保護(ユーザーの明示マーク) */}
                      {e.audioBytes ? ` · ${formatAudioBytes(e.audioBytes)}` : ''}
                      {e.audioProtected ? ' 🔒' : ''}
                    </span>
                  </>
                )}
                {/* S26-8: 右クリックと同一メニューへの左クリック経路(ホバー露出) */}
                <span
                  className="row-menu icon-btn"
                  role="button"
                  title={t('会議の操作（名前を変更・フォルダへ移動・Finderで表示・削除）', 'Meeting actions (rename, move, show in Finder, or delete)')}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    applySelection(clickHistorySelection(selection, e.stamp, visibleStamps, { meta: false, shift: false }))
                    openMenu({ kind: 'session', stamp: e.stamp })
                  }}
                >
                  <EllipsisIcon />
                </span>
              </button>
            ))}
          </div>
        ))}
        {groups.length === 0 && (
          <p className="empty">
            {query
              ? t('一致する会議がありません', 'No matching meetings')
              : folderId
                ? t('このフォルダは空です（会議を右クリック→「フォルダへ移動」）', 'This folder is empty. Right-click a meeting to move it here.')
                : t('会議を終了するとここに履歴が並びます', 'Completed meetings appear here')}
          </p>
        )}
      </div>
      {onPowerUp && (
        <div className="sidebar-foot" data-sidebar-foot>
          {renderAccountEntry
            ? renderAccountEntry({ label: t(...sidebarFoot.label), beta: sidebarFoot.beta })
            : <span className="sidebar-plan">{t(...sidebarFoot.label)}{sidebarFoot.beta && <small>β</small>}</span>}
          <button type="button" className="power-up" onClick={onPowerUp}>{t(...sidebarFoot.action)}</button>
        </div>
      )}
    </aside>
  )
}
