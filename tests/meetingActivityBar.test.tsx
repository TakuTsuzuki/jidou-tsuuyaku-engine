import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { MeetingActivityState } from '@shared/meetingActivity'
import { MeetingActivityBar } from '../src/renderer/src/components/MeetingActivityBar'

afterEach(() => { window.meetingActivity = undefined; vi.useRealTimers() })

function fixture(overrides: Partial<NonNullable<typeof window.meetingActivity>> = {}) {
  let push: ((state: MeetingActivityState | null) => void) | undefined
  const bridge = {
    getUiLanguage: async () => 'ja' as const, captionOpenMain: vi.fn().mockResolvedValue(undefined),
    getIdleState: async () => null, respondToIdleWarning: async () => {},
    getActivityState: async () => null, stopMeeting: vi.fn().mockResolvedValue(undefined),
    on: (channel: string, callback: (...args: unknown[]) => void) => {
      if (channel === IPC.M2R.MEETING_ACTIVITY_STATE) push = callback as typeof push
      return () => {}
    },
    ...overrides
  }
  window.meetingActivity = bridge
  render(<MeetingActivityBar />)
  return { bridge, push: (state: MeetingActivityState | null) => act(() => push?.(state)) }
}

it('S60-6 says a meeting is running and returns to the main window', () => {
  const { bridge } = fixture()
  expect(screen.getByRole('group', { name: '会議中' })).toBeVisible()
  expect(screen.getByText('会議中')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '会議中 — 本体を開く' }))
  expect(bridge.captionOpenMain).toHaveBeenCalledOnce()
})

it('S60-6 shows the elapsed meeting time and keeps counting', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(new Date('2026-09-23T10:00:00Z'))
  const { push } = fixture()
  push({ startedAtMs: Date.parse('2026-09-23T09:12:48Z') })
  expect(screen.getByText('47:12')).toBeVisible()
  act(() => { vi.advanceTimersByTime(1_000) })
  expect(screen.getByText('47:13')).toBeVisible()
  push(null)
  expect(screen.queryByText(/\d+:\d{2}/)).toBeNull()
})

it('S60-6 ends the meeting from the indicator and offers a retry after a failure', async () => {
  const stopMeeting = vi.fn().mockRejectedValueOnce(new Error('synthetic')).mockResolvedValue(undefined)
  fixture({ stopMeeting })
  fireEvent.click(screen.getByRole('button', { name: '会議を終了' }))
  const retry = await screen.findByRole('button', { name: '会議の終了を再試行' })
  expect(retry).toHaveAttribute('title', '終了できませんでした。クリックして再試行')
  fireEvent.click(retry)
  await waitFor(() => expect(stopMeeting).toHaveBeenCalledTimes(2))
  expect(await screen.findByRole('button', { name: '会議を終了' })).toBeEnabled()
})

it('S60-6 a failed window restore can be retried', async () => {
  const captionOpenMain = vi.fn().mockRejectedValueOnce(new Error('test')).mockResolvedValue(undefined)
  fixture({ captionOpenMain })
  const open = screen.getByRole('button', { name: '会議中 — 本体を開く' })
  fireEvent.click(open)
  await waitFor(() => expect(open).toHaveAttribute('title', 'クリックして再試行'))
  fireEvent.click(open)
  await waitFor(() => expect(open).toHaveAttribute('title', '会議中 — 本体を開く'))
  expect(captionOpenMain).toHaveBeenCalledTimes(2)
})
