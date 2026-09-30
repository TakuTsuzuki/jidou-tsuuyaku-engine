import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS, type SafeSettings, type SettingsPatch } from '@shared/types'
import { myCalendarsView, type EventCalendar } from '@shared/myCalendars'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => null
}))
vi.mock('@edition/renderer', () => ({ EditionCredentialSettings: () => null }))

import { SettingsModal } from '../src/renderer/src/components/SettingsModal'
import { MyCalendarsSheet } from '../src/renderer/src/components/MyCalendarsSheet'
import { ConfirmSheet } from '../src/renderer/src/components/ConfirmSheet'

const calendar = (id: string, title: string, extra: Partial<EventCalendar> = {}): EventCalendar => ({
  id, title, sourceId: 'src-google', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
  allowsContentModifications: true, isSubscribed: false, isDefault: false, type: 'calDAV', ...extra
})
// owner 2026-09-28 の形: 自分の Google アカウント内に同僚のカレンダーが並ぶ
const calendars = [calendar('own', 'tsuzuki@epistra.jp'), calendar('tozuka', 'Tozuka (Epistra)')]

afterEach(() => { Reflect.deleteProperty(window, 'cockpit') })

describe('S78-4 リンクするときに「どれがあなたのカレンダーですか」と聞く', () => {
  it('推定だけを初期チェックにし、「この選択で決定」を押すまで保存しない。同僚のカレンダーは推さない', async () => {
    const saveSettings = vi.fn(async (patch: SettingsPatch) => patch)
    Object.defineProperty(window, 'cockpit', { configurable: true, value: { saveSettings } })
    const onDecided = vi.fn()
    render(<MyCalendarsSheet view={myCalendarsView('fullAccess', null, calendars, null)} onDecided={onDecided} onLater={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'どれがあなたのカレンダーですか' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'tsuzuki@epistra.jp' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Tozuka (Epistra)' })).not.toBeChecked()
    expect(saveSettings).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'この選択で決定' }))
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ myCalendarIds: ['own'] }))
    expect(onDecided).toHaveBeenCalledOnce()
  })

  it('「あとで」は保存しない(決めるまで予定は読まない)', async () => {
    const saveSettings = vi.fn()
    Object.defineProperty(window, 'cockpit', { configurable: true, value: { saveSettings } })
    const onLater = vi.fn()
    render(<MyCalendarsSheet view={myCalendarsView('fullAccess', null, calendars, null)} onDecided={() => {}} onLater={onLater} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'あとで' }))
    expect(onLater).toHaveBeenCalledOnce()
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('設定の「自分のカレンダー」: 未設定なら決定を押すまで保存せず、決定後の変更はそのまま保存する', async () => {
    const { openaiApiKey: _secret, ...plain } = DEFAULT_SETTINGS
    let saved: SafeSettings = { ...plain, calendarSync: true, hasOpenaiKey: false }
    const saveSettings = vi.fn(async (patch: SettingsPatch) => { saved = { ...saved, ...patch }; return saved })
    Object.defineProperty(window, 'cockpit', { configurable: true, value: {
      getSettings: async () => saved,
      saveSettings,
      listCalendars: async () => [],
      calendarBackfillCandidates: async () => [],
      myCalendars: async () => myCalendarsView('fullAccess', saved.myCalendarIds, calendars, null)
    } })
    render(<SettingsModal
      deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
      focusSection="calendar"
      onClose={() => {}}
      onOpenBilling={() => {}}
    />)
    const user = userEvent.setup()
    const tozuka = await screen.findByRole('checkbox', { name: 'Tozuka (Epistra)' })
    expect(screen.getByRole('checkbox', { name: 'tsuzuki@epistra.jp' })).toBeChecked()
    expect(screen.getByText(/まだ決まっていません/u)).toBeInTheDocument()
    await user.click(tozuka)
    await user.click(tozuka)
    expect(saveSettings).not.toHaveBeenCalledWith(expect.objectContaining({ myCalendarIds: expect.anything() }))
    await user.click(screen.getByRole('button', { name: 'この選択で決定' }))
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ myCalendarIds: ['own'] }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'この選択で決定' })).toBeNull())
    await user.click(screen.getByRole('checkbox', { name: 'tsuzuki@epistra.jp' }))
    await waitFor(() => expect(saveSettings).toHaveBeenLastCalledWith({ myCalendarIds: [] }))
  })

  it('S78-3 確定シート: 前に選んだ紐付け・「紐付けない」を初期選択にし、確定し直しで消さない', async () => {
    const minutesConfirm = vi.fn().mockResolvedValue({ ok: true, confirmedAt: 'now', linkedEvent: null })
    const base = {
      calendarCandidates: vi.fn().mockResolvedValue({ window: { startMs: 1, endMs: 2 }, candidates: [], myCalendarsSet: true }),
      minutesConfirm,
      getSettings: vi.fn().mockResolvedValue({ calendarSync: true, calendarTargetId: null }),
      listCalendars: vi.fn().mockResolvedValue([])
    }
    Object.defineProperty(window, 'cockpit', { configurable: true, value: { ...base,
      minutesRecordGet: vi.fn().mockResolvedValue({ confirmedAt: 'x', linkedEvent: { eventId: 'e-1', title: '顧客定例', calendar: 'tsuzuki@epistra.jp' }, linkedNone: false, calendarEvent: null })
    } })
    const first = render(<ConfirmSheet stamp="meeting-20260928-150021" defaultTitle="議事録" onClose={() => {}} onConfirmed={() => {}} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByRole('radio', { name: /顧客定例/u })).toBeChecked())
    await user.click(screen.getByRole('button', { name: '確定して終了' }))
    await waitFor(() => expect(minutesConfirm).toHaveBeenCalledWith(expect.objectContaining({ choice: { kind: 'link', eventId: 'e-1', title: '顧客定例', calendar: 'tsuzuki@epistra.jp' } })))
    first.unmount()

    Object.defineProperty(window, 'cockpit', { configurable: true, value: { ...base,
      minutesRecordGet: vi.fn().mockResolvedValue({ confirmedAt: 'x', linkedEvent: null, linkedNone: true, calendarEvent: null })
    } })
    render(<ConfirmSheet stamp="meeting-20260928-150021" defaultTitle="議事録" onClose={() => {}} onConfirmed={() => {}} />)
    await waitFor(() => expect(screen.getByRole('radio', { name: '紐付けない' })).toBeChecked())
  })

  it('確定シート: 自分のカレンダーが未設定なら候補の代わりに選ぶ導線を出す', async () => {
    Object.defineProperty(window, 'cockpit', { configurable: true, value: {
      calendarCandidates: vi.fn().mockResolvedValue({ window: { startMs: 1, endMs: 2 }, candidates: [], myCalendarsSet: false }),
      minutesConfirm: vi.fn(),
      getSettings: vi.fn().mockResolvedValue({ calendarSync: true, calendarTargetId: null }),
      listCalendars: vi.fn().mockResolvedValue([])
    } })
    const onOpenCalendarSettings = vi.fn()
    render(<ConfirmSheet stamp="meeting-20260928-150021" defaultTitle="議事録" onClose={() => {}} onConfirmed={() => {}} onOpenCalendarSettings={onOpenCalendarSettings} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: '自分のカレンダーを選ぶ' }))
    expect(onOpenCalendarSettings).toHaveBeenCalledOnce()
  })
})
