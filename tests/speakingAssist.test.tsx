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

// ---- S4-7 / AP-128: 始められない理由と直し方を、発話アシストの中で完結させる ----

const SAME_LANGUAGE_GUARD = { available: false, reason: 'same_language_pair', action: 'select_other_language' }
function setupSameLanguage(initial: unknown = { phase: 'idle' }) {
  const listeners = new Map<string, (value: any) => void>()
  const snapshot = (otherLanguage: string, revision: number) => ({
    hydration: 'ready', pending: false, issue: 'none', selectableLanguages: ['ja', 'en', 'zh-Hans'],
    preferences: { selfLanguage: 'ja', otherLanguage, revision }
  })
  const command = vi.fn(async (value: { otherLanguage: string }) => ({ ok: true, snapshot: snapshot(value.otherLanguage, 30) }))
  const ptt = vi.fn(async () => {})
  window.speakingAssist = {
    getUiLanguage: async () => 'ja', getSpeakState: async () => initial,
    getStatus: async () => ({ virtualMicLabel: 'NinjaMic 16ch', listening: false, consecutiveGuard: SAME_LANGUAGE_GUARD }),
    languagePreferencesSnapshot: async () => ({ ok: true, snapshot: snapshot('ja', 29) }),
    languagePreferencesCommand: command,
    speakPtt: ptt, speakCancel: vi.fn(async () => {}), openMain: vi.fn(async () => {}), close: vi.fn(async () => {}),
    on: (channel: string, listener: (value: unknown) => void) => { listeners.set(channel, listener); return () => listeners.delete(channel) }
  } as any
  const view = render(<SpeakingAssist />)
  return { ...view, command, ptt, snapshot, push: (channel: string, value: unknown) => act(() => listeners.get(channel)?.(value)) }
}

it('S4-7 自分=相手=日本語では押せなくし、理由と相手の言語の選択をその場に出す', async () => {
  const ui = setupSameLanguage()
  const note = await screen.findByText('相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。')
  expect(note).toHaveAttribute('role', 'status')
  // 会議外なので「録音と文字起こしは継続します」とは書かない
  expect(screen.queryByText(/録音と文字起こしは継続します/u)).toBeNull()
  expect(screen.queryByText(/もう一度お話しください/u)).toBeNull()
  const button = screen.getByRole('button', { name: /逐次通訳する/u })
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('title', '相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。')
  const select = screen.getByRole('combobox', { name: '相手の言語' })
  // 自分の言語は選択肢に出さない(選んでも通訳は始まらない)
  expect([...select.querySelectorAll('option')].map(option => option.textContent)).toEqual(['選択してください', 'English', '简体中文'])
  fireEvent.change(select, { target: { value: 'en' } })
  expect(ui.command).toHaveBeenCalledWith({ kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'en', expectedRevision: 29 })
  // main が新しい判定を公開すると押せるようになり、理由は消える
  ui.push(IPC.M2R.STATUS, { virtualMicLabel: 'NinjaMic 16ch', listening: false, consecutiveGuard: { available: true } })
  await waitFor(() => expect(screen.getByRole('button', { name: /逐次通訳する/u })).not.toBeDisabled())
  expect(screen.getByText('English')).toBeVisible()
  expect(screen.queryByRole('combobox', { name: '相手の言語' })).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('待機中')
})

it('S4-7 言語の変更に失敗したら元の選択のまま失敗を知らせる', async () => {
  const ui = setupSameLanguage()
  ui.command.mockResolvedValueOnce({ ok: false, reason: 'revision_conflict' } as any)
  fireEvent.change(await screen.findByRole('combobox', { name: '相手の言語' }), { target: { value: 'en' } })
  expect(await screen.findByRole('alert')).toHaveTextContent('相手の言語を変更できませんでした。もう一度お試しください。')
  expect(screen.getByRole('button', { name: /逐次通訳する/u })).toBeDisabled()
})

it('S4-7 キーで押して断られたら、理由を出す(「もう一度お話しください」にしない)', async () => {
  const ui = setup({ phase: 'idle', terminal: { kind: 'not_started', guard: { available: false, reason: 'ninjamic_unavailable', action: 'rerun_ninjamic_diagnostics' } } })
  expect(await screen.findByRole('alert')).toHaveTextContent('NinjaMicの送出診断を確認できないため逐次通訳を開始できません。')
  expect(screen.queryByText(/もう一度お話しください/u)).toBeNull()
  // 押す前の判定では分からない理由なので、ボタンは押せる(次の押下で測り直す)
  expect(screen.getByRole('button', { name: /逐次通訳する/u })).not.toBeDisabled()
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'idle', terminal: { kind: 'not_started' } })
  expect(screen.getByRole('alert')).toHaveTextContent('逐次通訳を開始できませんでした。もう一度お試しください。')
})

it('S4-7 押した直後から準備中を出し、話し始めてよいのは「聞いています」からと伝える', async () => {
  const ui = setup()
  await screen.findByRole('button', { name: /逐次通訳する/u })
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'idle', preparing: true })
  expect(screen.getByRole('status')).toHaveTextContent('準備しています…「聞いています」と出たら話してください')
  const button = screen.getByRole('button', { name: /準備しています…/u })
  expect(button).toHaveAttribute('aria-busy', 'true')
  expect(button).not.toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '発話を取り消す' }))
  expect(ui.cancel).toHaveBeenCalledOnce()
  ui.push(IPC.M2R.SPEAK_STATE, { phase: 'recording', partial: '' })
  expect(screen.getByRole('status')).toHaveTextContent('聞いています')
})
