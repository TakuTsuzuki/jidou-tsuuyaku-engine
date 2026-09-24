import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { ShortcutSettings } from '../src/renderer/src/components/ShortcutSettings'

const snapshot = {
  bindings: { meeting: null, speak: { kind: 'modifier', key: 'fn', gesture: 'double-tap' }, cancel: null, captions: null },
  availability: { meeting: 'disabled', speak: 'ready', cancel: 'disabled', captions: 'disabled' }, launchAtLogin: false
}
afterEach(() => { window.cockpit = undefined })
function setup(initial: unknown = snapshot) {
  const listeners = new Map<string, (value: any) => void>()
  const setShortcut = vi.fn(async (action, binding) => ({ ok: true, snapshot: { ...snapshot, bindings: { ...snapshot.bindings, [action]: binding } } }))
  const begin = vi.fn(async () => ({ token: 'capture-1' }))
  const end = vi.fn(async () => {})
  window.cockpit = {
    getShortcuts: vi.fn(async () => initial), setShortcut, beginShortcutCapture: begin, endShortcutCapture: end,
    setLaunchAtLogin: vi.fn(async () => ({ ok: false, reason: 'save-failed', snapshot })),
    speakAssistShow: vi.fn(async () => {}), openPrivacySettings: vi.fn(async () => {}),
    on: (channel: string, listener: (value: unknown) => void) => { listeners.set(channel, listener); return () => listeners.delete(channel) }
  } as any
  const view = render(<ShortcutSettings />)
  return { ...view, setShortcut, begin, end, push: (channel: string, value: unknown) => act(() => listeners.get(channel)?.(value)) }
}

it('S60-8 records a modified key, waits for capture release, then shows only the acknowledged binding', async () => {
  const ui = setup()
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await waitFor(() => expect(ui.begin).toHaveBeenCalledOnce())
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true })
  expect(ui.end).not.toHaveBeenCalled()
  fireEvent.keyUp(window, { code: 'KeyK', key: 'k' })
  await waitFor(() => expect(ui.end).toHaveBeenCalledWith('capture-1'))
  expect(ui.setShortcut).not.toHaveBeenCalled()
  // end() の呼び出しと、その応答後に「保存」が描画されるまでの間に1 tick ある(全体実行の負荷下で顕在化)
  fireEvent.click(await screen.findByRole('button', { name: '保存' }))
  await waitFor(() => expect(ui.setShortcut).toHaveBeenCalledWith('meeting', { kind: 'key', code: 'KeyK', modifiers: ['command'] }))
  expect(await screen.findByRole('status')).toHaveTextContent('保存済み')
})

it('S60-8 rejects plain letters and repeats, cancels capture with Escape, and never saves', async () => {
  const ui = setup()
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k' })
  expect(await screen.findByRole('alert')).toHaveTextContent('⌘、⌥、⌃のいずれかを組み合わせてください。')
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true, repeat: true })
  expect(ui.end).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' })
  await waitFor(() => expect(ui.end).toHaveBeenCalledOnce())
  expect(ui.setShortcut).not.toHaveBeenCalled()
})

it('S60-8 accepts a native modifier only for the active token and offers hold only for speaking', async () => {
  const ui = setup()
  fireEvent.click(await screen.findByRole('button', { name: '逐次通訳を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  ui.push(IPC.M2R.SHORTCUT_CAPTURE, { token: 'old', key: 'rcmd' })
  expect(ui.end).not.toHaveBeenCalled()
  ui.push(IPC.M2R.SHORTCUT_CAPTURE, { token: 'capture-1', key: 'rcmd' })
  const gesture = await screen.findByRole('combobox', { name: '押し方' })
  fireEvent.change(gesture, { target: { value: 'hold' } })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(ui.setShortcut).toHaveBeenCalledWith('speak', { kind: 'modifier', key: 'rcmd', gesture: 'hold' }))
})

it('S60-8 preserves the actual setting after a rejected save and requires explicit removal', async () => {
  const ui = setup()
  ui.setShortcut.mockResolvedValueOnce({ ok: false, reason: 'duplicate', conflict: 'speak', snapshot } as any)
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true })
  expect(ui.end).not.toHaveBeenCalled()
  fireEvent.keyUp(window, { code: 'KeyK', key: 'k' })
  fireEvent.click(await screen.findByRole('button', { name: '保存' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('このキーは別の操作で使用中です。')
  expect(screen.queryByText('保存済み')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '中止' }))
  fireEvent.click(screen.getByRole('button', { name: '逐次通訳を解除' }))
  await waitFor(() => expect(ui.setShortcut).toHaveBeenLastCalledWith('speak', null))
})

it('S60-8 releases a capture that arrives after the settings pane unmounts', async () => {
  const ui = setup()
  let resolve!: (value: { token: string }) => void
  ui.begin.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  ui.unmount()
  await act(async () => { resolve({ token: 'late' }) })
  expect(ui.end).toHaveBeenCalledWith('late')
})

it('S60-8 does not turn login launch on when the OS rejects the update, and ignores a late initial snapshot', async () => {
  let resolve!: (value: unknown) => void
  const ui = setup(new Promise(done => { resolve = done }))
  ui.push(IPC.M2R.SHORTCUTS_CHANGED, { ...snapshot, launchAtLogin: true })
  await act(async () => { resolve(snapshot) })
  const launch = screen.getByRole('switch', { name: 'ログイン時に起動' })
  expect(launch).toBeChecked()
  fireEvent.click(launch)
  expect(await screen.findByRole('alert')).toHaveTextContent('設定を保存できませんでした。')
})

it('S60-8 waits for every recorded key to be released before ending capture', async () => {
  const ui = setup()
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  fireEvent.keyDown(window, { code: 'MetaLeft', key: 'Meta', metaKey: true })
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true })
  fireEvent.keyUp(window, { code: 'KeyK', key: 'k', metaKey: true })
  expect(ui.end).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  fireEvent.keyUp(window, { code: 'MetaLeft', key: 'Meta' })
  await waitFor(() => expect(ui.end).toHaveBeenCalledOnce())
  expect(await screen.findByRole('button', { name: '保存' })).toBeEnabled()
})

it('S60-8 keeps saving unavailable when capture release fails and allows cancellation retry', async () => {
  const ui = setup()
  ui.end.mockRejectedValueOnce(new Error('synthetic release failed'))
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true })
  fireEvent.keyUp(window, { code: 'KeyK', key: 'k' })
  expect(await screen.findByRole('alert')).toHaveTextContent('キーの取得を終了できませんでした。')
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '中止' }))
  await waitFor(() => expect(ui.end).toHaveBeenCalledTimes(2))
  expect(ui.setShortcut).not.toHaveBeenCalled()
})

it('S60-8 offers the permission settings action after a registration permission rejection', async () => {
  const ui = setup()
  ui.setShortcut.mockResolvedValueOnce({ ok: false, reason: 'permission-required', snapshot } as any)
  fireEvent.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
  await screen.findByText('キーを押してください。Escで中止します。')
  ui.push(IPC.M2R.SHORTCUT_CAPTURE, { token: 'capture-1', key: 'rcmd' })
  await screen.findByRole('combobox', { name: '押し方' })
  expect(screen.queryByRole('option', { name: '長押し' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  const permission = await screen.findByRole('button', { name: '権限設定を開く…' })
  expect(screen.getByRole('alert')).toHaveTextContent('入力監視の許可が必要です。')
  fireEvent.click(permission)
  expect(window.cockpit!.openPrivacySettings).toHaveBeenCalledOnce()
})

it('S60-8 offers legacy restoration only when earlier assignments were changed', async () => {
  const ui = setup({ ...snapshot, legacyAssignmentsChanged: true })
  const saveSettings = vi.fn(async () => ({ hotkeyClaimResult: { state: 'restored' } }))
  Object.assign(window.cockpit!, { saveSettings, getShortcuts: async () => snapshot })
  fireEvent.click(await screen.findByRole('button', { name: '以前変更したキー割り当てを戻す' }))
  await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ hotkeySetup: 'restored' }))
  expect(await screen.findByText('保存済み')).toBeVisible()
  expect(screen.queryByRole('button', { name: '以前変更したキー割り当てを戻す' })).toBeNull()
  expect(ui.setShortcut).not.toHaveBeenCalled()
})
