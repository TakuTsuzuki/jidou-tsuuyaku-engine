import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { PTT_HOLD_MS } from '@shared/ptt'
import { SpeakingAssist } from '../src/renderer/src/components/SpeakingAssist'

const preferences = { ok: true, snapshot: { hydration: 'ready', pending: false, preferences: { selfLanguage: 'ja', otherLanguage: 'zh-Hans', revision: 1 }, issue: 'none' } }
afterEach(() => { delete window.speakingAssist })
function setup(initial: unknown = { phase: 'idle' }) {
  const listeners = new Map<string, (value: any) => void>()
  const ptt = vi.fn(async () => {})
  const cancel = vi.fn(async () => {})
  const open = vi.fn(async () => {})
  window.speakingAssist = {
    getUiLanguage: async () => 'ja', getSpeakState: async () => initial,
    getStatus: async () => ({ virtualMicLabel: 'Test route' }), languagePreferencesSnapshot: async () => preferences,
    speakPtt: ptt, speakCancel: cancel, openMain: open, close: vi.fn(async () => {}),
    on: (channel: string, listener: (value: unknown) => void) => { listeners.set(channel, listener); return () => listeners.delete(channel) }
  } as any
  const view = render(<SpeakingAssist />)
  return { ...view, ptt, cancel, open, push: (channel: string, value: unknown) => act(() => listeners.get(channel)?.(value)) }
}

it('S60-9 identifies the app and selected languages, and supports keyboard start and cancellation', async () => {
  const ui = setup()
  expect(await screen.findByRole('main', { name: '自動通訳くん 発話アシスト' })).toBeVisible()
  const button = await screen.findByRole('button', { name: /逐次通訳する/u })
  expect(screen.getByText('日本語')).toBeVisible()
  expect(screen.getByText('简体中文')).toBeVisible()
  await waitFor(() => expect(button).not.toBeDisabled())
  button.focus()
  await userEvent.setup().keyboard('{Enter}')
  expect(ui.ptt).toHaveBeenCalledWith('tap')
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'recording', partial: '合成テスト' })
  expect(screen.getByText('合成テスト')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '発話を取り消す' }))
  expect(ui.cancel).toHaveBeenCalledOnce()
  expect(screen.getByRole('status')).not.toHaveTextContent('取り消しました')
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'idle', terminal: { kind: 'cancelled' } })
  expect(screen.getByRole('status')).toHaveTextContent('発話を取り消しました。')
})

it('S60-9 directs a missing microphone to the real main-window action', async () => {
  const ui = setup()
  await screen.findByRole('button', { name: /逐次通訳する/u })
  ui.push(IPC.M2R.STATUS, { virtualMicLabel: null })
  expect(screen.getByText('仮想マイクが見つかりません。本体で音声設定を確認してください。')).toBeVisible()
  expect(screen.queryByText(/クリックでセットアップ診断を開く/u)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '本体を開く' }))
  expect(ui.open).toHaveBeenCalledOnce()
})

it('S60-9 shows a terminal failure and does not confuse lack of delivery with success', async () => {
  const ui = setup({ phase: 'idle', terminal: { kind: 'failed' } })
  expect(await screen.findByRole('alert')).toHaveTextContent('通訳できませんでした。もう一度お話しください。')
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'idle', terminal: { kind: 'playback', outcome: { kind: 'undelivered', effectKey: 'synthetic', reason: 'route-unavailable' } } })
  expect(screen.getByRole('alert')).toHaveTextContent('音声を送れませんでした。')
  expect(screen.queryByText('送出が完了しました。')).toBeNull()
})

it('S60-9 ignores a stale initial speech read and blocks consecutive interpretation during live mode', async () => {
  let resolve!: (value: unknown) => void
  const ui = setup(new Promise(done => { resolve = done }))
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'live', text: 'synthetic' })
  await act(async () => { resolve({ phase: 'idle' }) })
  expect(screen.getByRole('button', { name: /逐次通訳する/u })).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('同時通訳中')
})

it('S60-9 leaves a failed cancel visible without pretending the current speech stopped', async () => {
  const ui = setup({ phase: 'speaking', text: 'synthetic' })
  ui.cancel.mockRejectedValueOnce(new Error('synthetic rejected IPC'))
  fireEvent.click(await screen.findByRole('button', { name: '発話を取り消す' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('操作を反映できませんでした。もう一度お試しください。')
  expect(screen.getByText('synthetic')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '発話を取り消す' }))
  await waitFor(() => expect(ui.cancel).toHaveBeenCalledTimes(2))
})

it('S60-9 releases a hold and permits cancellation while speech preparation is still pending', async () => {
  const ui = setup()
  const button = await screen.findByRole('button', { name: /逐次通訳する/u })
  await waitFor(() => expect(button).not.toBeDisabled())
  let finish!: () => void
  ui.ptt.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(button)
    await act(async () => { vi.advanceTimersByTime(PTT_HOLD_MS) })
    expect(ui.ptt).toHaveBeenCalledWith('hold-start')
    fireEvent.pointerUp(button)
    expect(ui.ptt).toHaveBeenLastCalledWith('hold-end')
    fireEvent.click(screen.getByRole('button', { name: '発話を取り消す' }))
    expect(ui.cancel).toHaveBeenCalledOnce()
    await act(async () => { finish() })
  } finally { vi.useRealTimers() }
})

it('S60-9 can close the window while a tap-start is preparing without cancelling speech', async () => {
  const ui = setup()
  const button = await screen.findByRole('button', { name: /逐次通訳する/u })
  await waitFor(() => expect(button).not.toBeDisabled())
  let finish!: () => void
  ui.ptt.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  fireEvent.click(button)
  expect(ui.ptt).toHaveBeenCalledWith('tap')
  fireEvent.click(screen.getByRole('button', { name: 'ウィンドウを閉じる' }))
  expect(window.speakingAssist!.close).toHaveBeenCalledOnce()
  expect(ui.cancel).not.toHaveBeenCalled()
  await act(async () => { finish() })
})
