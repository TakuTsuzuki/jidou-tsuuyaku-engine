import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MeetingActivityBar } from '../src/renderer/src/components/MeetingActivityBar'

afterEach(() => { window.meetingActivity = undefined })
it('S60-6 quiet activity remains visible and stop failure permits retry', async () => {
  let receive: (...args: unknown[]) => void = () => {}
  const stop = vi.fn().mockRejectedValueOnce(new Error('test')).mockResolvedValue(undefined)
  const open = vi.fn().mockResolvedValue(undefined)
  window.meetingActivity = { getUiLanguage: async () => 'ja', captionOpenMain: open,
    listenStop: stop, on: (_channel, listener) => { receive = listener; return () => {} } }
  render(<MeetingActivityBar />)
  act(() => receive({ active: true, level: 0 }))
  expect(screen.getByText('議事録中')).toBeVisible()
  fireEvent.click(screen.getByText('議事録中'))
  expect(open).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByLabelText('議事録を終了'))
  await waitFor(() => expect(screen.getByText('終了を再試行')).toBeVisible())
  fireEvent.click(screen.getByLabelText('議事録を終了'))
  expect(stop).toHaveBeenCalledTimes(2)
  act(() => receive({ active: false, level: 0 }))
  act(() => receive({ active: true, level: .5 }))
  expect(screen.getByLabelText('議事録を終了')).not.toBeDisabled()
  expect(screen.getByText('議事録中')).toBeVisible()
})
