import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmSheet } from '../src/renderer/src/components/ConfirmSheet'

const candidate = {
  eventId: 'event-1', title: '周次会议', calendar: 'Google', startMs: 1, endMs: 2,
  attendees: [{ name: 'Alice', email: 'alice@example.com', isCurrentUser: false }]
}

function cockpit({
  candidates = Promise.resolve([candidate]),
  calendarSync = true,
  calendarTargetId = 'cal-1',
  result = { ok: true, confirmedAt: '2026-09-21T00:00:00Z', linkedEvent: null }
}: {
  candidates?: Promise<typeof candidate[]>
  calendarSync?: boolean
  calendarTargetId?: string | null
  result?: unknown
} = {}) {
  const minutesConfirm = vi.fn().mockResolvedValue(result)
  const calendarCandidates = vi.fn().mockImplementation(async () => ({
    window: { startMs: 1, endMs: 2 }, candidates: await candidates
  }))
  Object.defineProperty(window, 'cockpit', { configurable: true, value: {
    calendarCandidates,
    minutesConfirm,
    getSettings: vi.fn().mockResolvedValue({ calendarSync, calendarTargetId }),
    listCalendars: vi.fn().mockResolvedValue([{ id: 'cal-1', title: '仕事', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true }])
  } })
  return { minutesConfirm, calendarCandidates }
}

afterEach(() => { Reflect.deleteProperty(window, 'cockpit') })

describe('S74-3 ConfirmSheet v2', () => {
  it('候補があっても初期選択は常に新規予定', async () => {
    cockpit()
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByRole('radio', { name: '新しい予定を作成' })).toBeChecked()
    expect(screen.getByRole('radio', { name: /周次会议/ })).not.toBeChecked()
  })

  it('候補の遅着が利用者の選択を上書きしない', async () => {
    let resolveCandidates!: (value: typeof candidate[]) => void
    const delayed = new Promise<typeof candidate[]>(resolve => { resolveCandidates = resolve })
    cockpit({ candidates: delayed })
    const user = userEvent.setup()
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    await user.click(screen.getByRole('radio', { name: '紐付けない' }))
    resolveCandidates([candidate])
    await screen.findByRole('radio', { name: /周次会议/ })
    expect(screen.getByRole('radio', { name: '紐付けない' })).toBeChecked()
  })

  it('候補の選択は題名を編集可能な提案とする', async () => {
    cockpit()
    const user = userEvent.setup()
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    await user.click(await screen.findByRole('radio', { name: /周次会议/ }))
    const title = screen.getByRole('textbox', { name: '題名' })
    expect(title).toHaveValue('周次会议')
    await user.type(title, '・次回')
    expect(title).toHaveValue('周次会议・次回')
  })

  it('確定は縮約した IPC payload と設定の送信先表示を使う', async () => {
    const { minutesConfirm } = cockpit()
    const user = userEvent.setup()
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByText('仕事')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /周次会议/ }))
    await user.clear(screen.getByRole('textbox', { name: '題名' }))
    await user.type(screen.getByRole('textbox', { name: '題名' }), '顧客会議')
    await user.click(screen.getByRole('button', { name: '確定して終了' }))
    expect(minutesConfirm).toHaveBeenCalledWith({
      stamp: 'meeting-20260921-100000', title: '顧客会議',
      choice: { kind: 'link', eventId: 'event-1', title: '周次会议', calendar: 'Google' }
    })
  })

  it('カレンダー同期 OFF は候補を読まず、非書き込みを表示する', async () => {
    const { calendarCandidates } = cockpit({ calendarSync: false })
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByText('カレンダーには書き込みません（設定で ON にすると予定に残ります）')).toBeInTheDocument()
    expect(calendarCandidates).not.toHaveBeenCalled()
  })

  it('候補読取の失敗は送信先表示を巻き込まず、null は自動作成と表示する', async () => {
    cockpit({ candidates: Promise.reject(new Error('candidate unavailable')), calendarTargetId: null })
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByText('自動通訳くん(自動作成)')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '新しい予定を作成' })).toBeChecked()
  })

  it('失敗を1行で表示して再操作できる', async () => {
    cockpit({ candidates: Promise.resolve([]), result: { ok: false, reason: 'calendar_failed' } })
    const user = userEvent.setup()
    render(<ConfirmSheet stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    await user.click(await screen.findByRole('button', { name: '確定して終了' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('カレンダーへの書き込みに失敗しました')
    await waitFor(() => expect(screen.getByRole('button', { name: '確定して終了' })).toBeEnabled())
  })
})
