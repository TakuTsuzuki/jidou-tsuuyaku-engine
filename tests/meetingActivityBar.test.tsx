import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MeetingActivityBar } from '../src/renderer/src/components/MeetingActivityBar'

afterEach(() => { window.meetingActivity = undefined })

it('S60-6 offers one accessible action to return to the meeting, without an audio stream', () => {
  const open = vi.fn().mockResolvedValue(undefined)
  window.meetingActivity = { getUiLanguage: async () => 'ja', captionOpenMain: open, getIdleState: async () => null, respondToIdleWarning: async () => {}, on: () => () => {} }
  render(<MeetingActivityBar />)
  const indicator = screen.getByRole('button', { name: '議事録中 — 本体を開く' })
  expect(screen.getAllByRole('button')).toHaveLength(1)
  fireEvent.click(indicator)
  expect(open).toHaveBeenCalledOnce()
})

it('S60-6 a failed window restore can be retried', async () => {
  const open = vi.fn().mockRejectedValueOnce(new Error('test')).mockResolvedValue(undefined)
  window.meetingActivity = { getUiLanguage: async () => 'ja', captionOpenMain: open, getIdleState: async () => null, respondToIdleWarning: async () => {}, on: () => () => {} }
  render(<MeetingActivityBar />)
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(screen.getByRole('button')).toHaveAttribute('title', 'クリックして再試行'))
  fireEvent.click(screen.getByRole('button'))
  await waitFor(() => expect(screen.getByRole('button')).toHaveAttribute('title', '議事録中 — 本体を開く'))
  expect(open).toHaveBeenCalledTimes(2)
})
