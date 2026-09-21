import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmSheet } from '../src/renderer/src/components/ConfirmSheet'

const candidate = {
  eventId: 'event-1', title: '周次会议', calendar: 'Google', startMs: 1, endMs: 2,
  attendees: [{ name: 'Alice', email: 'alice@example.com', isCurrentUser: false }]
}

function cockpit(candidates = [candidate], result: unknown = { ok: true, record: { state: 'linked', revision: 1, inputHash: 'h' } }) {
  const minutesConfirm = vi.fn().mockResolvedValue(result)
  Object.defineProperty(window, 'cockpit', { configurable: true, value: {
    calendarCandidates: vi.fn().mockResolvedValue({ window: { startMs: 1, endMs: 2 }, candidates }),
    minutesConfirm,
    getSettings: vi.fn().mockResolvedValue({ calendarTargetId: 'cal-1' }),
    listCalendars: vi.fn().mockResolvedValue([{ id: 'cal-1', title: '仕事', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true }])
  } })
  return minutesConfirm
}

afterEach(() => { Reflect.deleteProperty(window, 'cockpit') })

describe('S74-3 ConfirmSheet', () => {
  it('候補ありは先頭候補、候補なしは新規予定を既定選択する', async () => {
    cockpit()
    const view = render(<ConfirmSheet entitled stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByRole('radio', { name: /周次会议/ })).toBeChecked()
    view.unmount()

    cockpit([])
    render(<ConfirmSheet entitled stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    expect(await screen.findByRole('radio', { name: '新しい予定を作成' })).toBeChecked()
  })

  it('確定で選択と題名を IPC payload にする', async () => {
    const confirm = cockpit()
    const user = userEvent.setup()
    render(<ConfirmSheet entitled stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    await user.clear(await screen.findByRole('textbox', { name: '題名' }))
    await user.type(screen.getByRole('textbox', { name: '題名' }), '顧客会議')
    await user.click(screen.getByRole('button', { name: '確定して終了' }))
    expect(confirm).toHaveBeenCalledWith({
      stamp: 'meeting-20260921-100000', entitled: true, title: '顧客会議', calendarId: 'cal-1',
      choice: { kind: 'link', eventId: 'event-1', title: '周次会议', calendar: 'Google' }
    })
  })

  it('失敗を1行で表示して再操作できる', async () => {
    cockpit([], { ok: false, reason: 'calendar_failed' })
    const user = userEvent.setup()
    render(<ConfirmSheet entitled stamp="meeting-20260921-100000" defaultTitle="議事録" onClose={() => undefined} onConfirmed={() => undefined} />)
    await user.click(await screen.findByRole('button', { name: '確定して終了' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('カレンダーへの書き込みに失敗しました')
    await waitFor(() => expect(screen.getByRole('button', { name: '確定して終了' })).toBeEnabled())
  })
})
