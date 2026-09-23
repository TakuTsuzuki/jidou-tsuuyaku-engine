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

  it('S73-7 連携を ON にすると、保存後にカレンダーに無い過去の会議を遡って残すか聞く', async () => {
    const { openaiApiKey: _secret, ...plain } = DEFAULT_SETTINGS
    let saved: SafeSettings = { ...plain, calendarSync: false, hasOpenaiKey: false }
    const order: string[] = []
    const calendarBackfill = vi.fn(async (stamps: string[]) => ({ written: stamps.length, failed: 0 }))
    window.cockpit = {
      getSettings: async () => saved,
      saveSettings: async (patch: SettingsPatch) => { order.push('save'); saved = { ...saved, ...patch }; return saved },
      listCalendars: async () => [],
      requestCalendarAccess: async () => ({ granted: true, authorization: 'fullAccess' }),
      calendarBackfillCandidates: async () => {
        order.push(`candidates:${String(saved.calendarSync)}`)
        return [
          { stamp: 'meeting-20260923-100000', title: '週次定例', startMs: 2 },
          { stamp: 'meeting-20260919-100000', title: '試し録音', startMs: 1 }
        ]
      },
      calendarBackfill
    } as never

    render(<SettingsModal
      deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
      onClose={() => {}}
      onOpenBilling={() => {}}
    />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: '保存とプライバシー' }))
    await user.click(screen.getByRole('checkbox', { name: /会議をカレンダーに残す/u }))
    expect(await screen.findByText(/カレンダーにまだ無い直近30日の会議が 2 件あります/u)).toBeInTheDocument()
    expect(order).toEqual(['save', 'candidates:true'])
    // 一括では書かない: 既定は直近 1 件だけ選ばれている
    expect(screen.getByRole('checkbox', { name: /週次定例/u })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /試し録音/u })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: '選んだ 1 件を残す' }))
    expect(calendarBackfill).toHaveBeenCalledWith(['meeting-20260923-100000'])
    expect(await screen.findByText('1 件をカレンダーに残しました。')).toBeInTheDocument()
  })
})
