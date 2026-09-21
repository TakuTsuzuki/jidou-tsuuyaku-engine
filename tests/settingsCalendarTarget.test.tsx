import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS, type SafeSettings, type SettingsPatch } from '@shared/types'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => null
}))
vi.mock('@edition/renderer', () => ({ EditionCredentialSettings: () => null }))

import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

afterEach(() => { delete window.cockpit })

describe('S74-2 書き込み先カレンダー UI', () => {
  it('native select で一覧から選び、同期 OFF で無効化する(CORE-5: zh-Hans 題名)', async () => {
    const { openaiApiKey: _secret, ...plain } = DEFAULT_SETTINGS
    let saved: SafeSettings = { ...plain, calendarSync: true, hasOpenaiKey: false }
    const saveSettings = vi.fn(async (patch: SettingsPatch) => {
      saved = { ...saved, ...patch }
      return saved
    })
    window.cockpit = {
      getSettings: async () => saved,
      saveSettings,
      listCalendars: async () => [{
        id: 'cal-zh', title: '中国区会议', source: 'Google', sourceType: 'calDAV', allowsContentModifications: true
      }]
    } as never

    render(<SettingsModal
      deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
      onClose={() => {}}
      onOpenBilling={() => {}}
    />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: '保存とプライバシー' }))
    const select = await screen.findByRole('combobox', { name: '書き込み先カレンダー' })
    expect(select).toBeEnabled()
    await user.selectOptions(select, 'cal-zh')
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ calendarTargetId: 'cal-zh' }))
    await user.click(screen.getByRole('checkbox', { name: /会議をカレンダーに残す/u }))
    await waitFor(() => expect(select).toBeDisabled())
  })
})
