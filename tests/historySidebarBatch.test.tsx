import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HistorySidebar } from '../src/renderer/src/components/HistorySidebar'
import type { HistoryEntry } from '../src/shared/history'

const entries: HistoryEntry[] = [
  {
    stamp: 'meeting-20260829-100000', title: '会議A', startedAtMs: Date.now(),
    hasMinutes: true, hasRecording: true, folderId: null
  },
  {
    stamp: 'meeting-20260829-090000', title: '会議B', startedAtMs: Date.now() - 60_000,
    hasMinutes: true, hasRecording: true, folderId: null
  },
  {
    stamp: 'meeting-20260829-080000', title: '会議C', startedAtMs: Date.now() - 120_000,
    hasMinutes: false, hasRecording: false, folderId: null
  }
]

function renderSidebar() {
  return render(<HistorySidebar
    folders={[]}
    entries={entries}
    selectedStamp={null}
    listening={false}
    recording={false}
    liveBadge={0}
    onSelect={vi.fn()}
    onSelectLive={vi.fn()}
    onChanged={vi.fn()}
    onNewThread={vi.fn()}
    onHide={vi.fn()}
  />)
}

afterEach(() => {
  delete window.cockpit
})

describe('Q16 macOS history batch renderer', () => {
  it('Cmd選択後のmulti right-clickは選択を保持してordered stamps[]のmenuを開く', async () => {
    const context = vi.fn().mockResolvedValue({ action: 'none' })
    window.cockpit = { historyContextMenu: context } as never
    renderSidebar()
    const rowA = screen.getByText('会議A').closest('button')!
    const rowB = screen.getByText('会議B').closest('button')!

    fireEvent.click(rowA)
    fireEvent.click(rowB, { metaKey: true })
    expect(screen.getByText('2件選択')).toBeVisible()
    fireEvent.contextMenu(rowB)

    await waitFor(() => expect(context).toHaveBeenCalledTimes(1))
    expect(context).toHaveBeenCalledWith({
      kind: 'sessions', stamps: ['meeting-20260829-100000', 'meeting-20260829-090000'], uiLanguage: 'ja'
    })
    expect(rowA).toHaveAttribute('aria-selected', 'true')
    expect(rowB).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByDisplayValue('会議B')).toBeNull()
  })

  it('Cmd+AとCmd-Deleteがconfirmなしでtyped batchを呼び、partialのfailedだけを選択維持する', async () => {
    const batch = vi.fn().mockResolvedValue({
      kind: 'partial',
      results: [
        { stamp: 'meeting-20260829-100000', status: 'succeeded' },
        { stamp: 'meeting-20260829-090000', status: 'failed', code: 'io-failed' },
        { stamp: 'meeting-20260829-080000', status: 'succeeded' }
      ]
    })
    window.cockpit = { historyBatch: batch } as never
    renderSidebar()
    const list = screen.getByRole('listbox', { name: '会議履歴' })
    fireEvent.keyDown(list, { key: 'a', metaKey: true })
    expect(screen.getByText('3件選択')).toBeVisible()
    fireEvent.keyDown(list, { key: 'Backspace', metaKey: true })

    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1))
    expect(batch).toHaveBeenCalledWith({
      operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      stamps: [
        'meeting-20260829-100000',
        'meeting-20260829-090000',
        'meeting-20260829-080000'
      ],
      action: { kind: 'trash-meetings' }
    })
    expect(await screen.findByText('1件選択')).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('2件完了、1件は未完了')
    expect(screen.getByText('会議B').closest('button')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('会議A').closest('button')).toHaveAttribute('aria-selected', 'false')
  })
})
