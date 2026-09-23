import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { MeetingIdleState } from '@shared/meetingIdle'
import { MeetingActivityBar } from '../src/renderer/src/components/MeetingActivityBar'

const warning: MeetingIdleState = { kind: 'warning', id: 7, remainingSeconds: 180, reason: 'quiet' }
afterEach(() => { window.meetingActivity = undefined })

function fixture(initial: MeetingIdleState | Promise<MeetingIdleState> = warning) {
  let listener: ((state: MeetingIdleState) => void) | undefined
  const respond = vi.fn(async (_id: number, _action: 'continue' | 'stop') => {})
  const open = vi.fn(async () => {})
  const off = vi.fn()
  window.meetingActivity = {
    getUiLanguage: async () => 'ja', captionOpenMain: open,
    getIdleState: async () => {
      expect(listener, 'subscribe before reading the snapshot').toBeDefined()
      return initial
    },
    respondToIdleWarning: respond,
    getActivityState: async () => null, stopMeeting: async () => {},
    on: (channel, callback) => {
      if (channel !== IPC.M2R.MEETING_IDLE_STATE) return () => {}
      listener = callback as (state: MeetingIdleState) => void
      return off
    }
  }
  const view = render(<MeetingActivityBar />)
  return { ...view, respond, open, off, publish: (state: MeetingIdleState) => act(() => listener?.(state)) }
}

it('S60-7 shows the main countdown without announcing every second and continues only after main clears it', async () => {
  const ui = fixture()
  await screen.findByRole('alertdialog', { name: '自動通訳くん 入力を終了しますか？' })
  expect(screen.getByRole('timer')).toHaveTextContent('あと 3:00 で入力を終了します。')
  expect(screen.getByRole('timer')).toHaveAttribute('aria-live', 'off')
  ui.publish({ kind: 'warning', id: 7, remainingSeconds: 119, reason: 'quiet' })
  expect(screen.getByRole('timer')).toHaveTextContent('あと 1:59 で入力を終了します。')
  fireEvent.click(screen.getByRole('button', { name: '続ける' }))
  await waitFor(() => expect(ui.respond).toHaveBeenCalledWith(7, 'continue'))
  expect(screen.getByRole('alertdialog')).toBeVisible()
  ui.publish(null)
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByRole('button', { name: '会議中 — 本体を開く' })).toBeVisible()
})

it('S60-7 shows stopping until main finishes and retries a failed stop without offering continue', async () => {
  const ui = fixture()
  fireEvent.click(await screen.findByRole('button', { name: '今すぐ終了' }))
  await waitFor(() => expect(ui.respond).toHaveBeenCalledWith(7, 'stop'))
  ui.publish({ kind: 'stopping', id: 7 })
  expect(screen.getByRole('status')).toHaveTextContent('入力を終了しています…')
  expect(screen.queryByRole('button', { name: '続ける' })).toBeNull()
  ui.publish({ kind: 'failed', id: 7 })
  expect(screen.getByRole('alertdialog', { name: '自動通訳くん 入力を終了できませんでした' })).toBeVisible()
  expect(screen.queryByRole('button', { name: '続ける' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '終了を再試行' }))
  await waitFor(() => expect(ui.respond).toHaveBeenCalledTimes(2))
  expect(ui.respond).toHaveBeenLastCalledWith(7, 'stop')
  fireEvent.click(screen.getByRole('button', { name: '本体を開く' }))
  expect(ui.open).toHaveBeenCalledOnce()
})

it.each([
  [warning, '入力を終了しますか？'],
  [{ kind: 'stopping', id: 7 }, '入力を終了しています…'],
  [{ kind: 'failed', id: 7 }, '入力を終了できませんでした']
] as const)('S60-7 identifies the application on a standalone %j card', async (state, title) => {
  fixture(state)
  const dialog = await screen.findByRole('alertdialog', { name: `自動通訳くん ${title}` })
  expect(screen.getByText('自動通訳くん')).toBeVisible()
  const icon = dialog.querySelector('img')
  expect(icon).toBeVisible()
  expect(icon).toHaveAttribute('src', expect.stringContaining('icon.png'))
  expect(icon).toHaveAttribute('alt', '')
})

it('S60-7 keeps a rejected response visible and retries the same action with the current warning id', async () => {
  const ui = fixture()
  ui.respond.mockRejectedValueOnce(new Error('synthetic rejected IPC'))
  fireEvent.click(await screen.findByRole('button', { name: '続ける' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('操作を反映できませんでした。もう一度お試しください。')
  fireEvent.click(screen.getByRole('button', { name: '再試行' }))
  await waitFor(() => expect(ui.respond).toHaveBeenCalledTimes(2))
  expect(ui.respond).toHaveBeenLastCalledWith(7, 'continue')
})

it('S60-7 discards the late initial read and a late response rejection after audio resumes', async () => {
  let resolve!: (state: MeetingIdleState) => void
  const initial = new Promise<MeetingIdleState>(done => { resolve = done })
  const ui = fixture(initial)
  ui.publish({ kind: 'warning', id: 8, remainingSeconds: 90, reason: 'quiet' })
  await act(async () => { resolve(warning) })
  expect(screen.getByRole('timer')).toHaveTextContent('1:30')
  let reject!: (error: Error) => void
  ui.respond.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  fireEvent.click(screen.getByRole('button', { name: '続ける' }))
  expect(ui.respond).toHaveBeenCalledWith(8, 'continue')
  ui.publish(null)
  await act(async () => { reject(new Error('old warning is no longer active')) })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  ui.unmount()
  expect(ui.off).toHaveBeenCalledOnce()
})

it('S60-7 allows keyboard action without automatically taking focus', async () => {
  const anchor = document.createElement('button')
  document.body.append(anchor)
  anchor.focus()
  const ui = fixture()
  try {
    const continueButton = await screen.findByRole('button', { name: '続ける' })
    expect(anchor).toHaveFocus()
    continueButton.focus()
    await userEvent.setup().keyboard('{Enter}')
    expect(ui.respond).toHaveBeenCalledWith(7, 'continue')
  } finally { anchor.remove() }
})

it('S60-7 keeps the main-window action when the initial read fails and recovers on the next event', async () => {
  const ui = fixture(Promise.reject(new Error('synthetic read failure')))
  const ring = screen.getByRole('button', { name: '会議中 — 本体を開く' })
  await waitFor(() => expect(ring).toHaveAttribute('title', '状態を確認できません。本体を開いてください。'))
  fireEvent.click(ring)
  expect(ui.open).toHaveBeenCalledOnce()
  ui.publish(warning)
  expect(screen.getByRole('alertdialog')).toBeVisible()
  ui.publish(null)
  expect(screen.getByRole('button', { name: '会議中 — 本体を開く' })).toHaveAttribute('title', '会議中 — 本体を開く')
})

it('S60-10 explains a topic warning without the quiet-audio wording', async () => {
  fixture({ kind: 'warning', id: 9, remainingSeconds: 180, reason: 'topic' })
  await screen.findByRole('alertdialog', { name: '自動通訳くん 入力を終了しますか？' })
  expect(screen.getByText('会議が終わり、別の会話になっているようです。')).toBeVisible()
  expect(screen.queryByText('しばらく音声が届いていません。')).toBeNull()
  expect(screen.getByRole('timer')).toHaveTextContent('あと 3:00 で入力を終了します。')
})
