import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MeetingActivityBar } from '../src/renderer/src/components/MeetingActivityBar'

afterEach(() => { window.meetingActivity = undefined })
it('S60-6 quiet activity remains visible and stop failure permits retry', async () => {
  let receive: (...args: unknown[]) => void = () => {}
  const stop = vi.fn().mockRejectedValueOnce(new Error('test')).mockResolvedValue(undefined)
  const open = vi.fn().mockResolvedValue(undefined)
  window.meetingActivity = { getUiLanguage: async () => 'ja', captionOpenMain: open,
    setCollapsed: vi.fn().mockResolvedValue(undefined), listenStop: stop, on: (_channel, listener) => { receive = listener; return () => {} } }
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

it('S60-6 collapse and expand only change the surface, never stop capture', () => {
  let receive: (...args: unknown[]) => void = () => {}
  const setCollapsed = vi.fn().mockResolvedValue(undefined)
  const stop = vi.fn()
  const open = vi.fn()
  window.meetingActivity = { getUiLanguage: async () => 'ja', captionOpenMain: open,
    setCollapsed, listenStop: stop, on: (_channel, listener) => { receive = listener; return () => {} } }
  render(<MeetingActivityBar />)
  act(() => receive({ active: true, level: .3, collapsed: false }))
  fireEvent.click(screen.getByLabelText('バーを折りたたむ'))
  expect(setCollapsed).toHaveBeenCalledWith(true)
  act(() => receive({ active: true, level: .3, collapsed: true }))
  expect(screen.queryByLabelText('議事録を終了')).not.toBeInTheDocument()
  fireEvent.click(screen.getByLabelText('議事録中 — バーを開く'))
  expect(setCollapsed).toHaveBeenLastCalledWith(false)
  act(() => receive({ active: true, level: .3, collapsed: false }))
  expect(screen.getByLabelText('議事録を終了')).toBeVisible()
  expect(stop).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})
