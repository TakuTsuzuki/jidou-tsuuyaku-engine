import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/renderer/src/App'
import { IPC } from '../src/shared/ipc'
import type { AppStatus } from '../src/shared/types'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { localProcessing } from '../src/shared/processingState'
import { myCalendarsView, type EventCalendar } from '../src/shared/myCalendars'

vi.mock('../src/renderer/src/language/LanguagePreferencesProvider', () => ({
  useLanguagePreferences: () => ({
    snapshot: {
      hydration: 'ready',
      preferences: { schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'user', v1MtimeAtMigration: null },
      selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
      pending: false,
      issue: 'none'
    },
    command: vi.fn()
  })
}))

const status = (listening: boolean): AppStatus => ({
  listening,
  recordingEnabled: false,
  sttEngine: 'test-stt',
  sttReady: true,
  translatorReady: true,
  processingState: localProcessing({ kind: 'ready', proofRevision: 'entry-1', checkedAt: '2026-09-29T00:00:00.000Z' }),
  pttReady: true
})

const calendar = (id: string, title: string): EventCalendar => ({
  id, title, sourceId: 'src-google', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
  allowsContentModifications: true, isSubscribed: false, isDefault: false, type: 'calDAV'
})
const calendars = [calendar('own', 'tsuzuki@epistra.jp'), calendar('tozuka', 'Tozuka (Epistra)')]

function installCockpit(initial: AppStatus, myCalendarIds: string[] | null = null) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const { openaiApiKey: _secret, ...safeSettings } = DEFAULT_SETTINGS
  const myCalendars = vi.fn(async () => myCalendarsView('fullAccess', myCalendarIds, calendars, null))
  window.cockpit = {
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener)
      listeners.set(channel, set)
      return () => set.delete(listener)
    }),
    getStatus: vi.fn().mockResolvedValue(initial),
    getSpeakState: vi.fn().mockResolvedValue({ phase: 'idle' }),
    getLiveMinutes: vi.fn().mockResolvedValue({ currentIssue: '', points: [], decisions: [], openQuestions: [] }),
    getSettings: vi.fn().mockResolvedValue({ ...safeSettings, calendarSync: true, myCalendarIds, hasOpenaiKey: false }),
    saveSettings: vi.fn(async (patch: object) => ({ ...safeSettings, ...patch, hasOpenaiKey: false })),
    historyList: vi.fn().mockResolvedValue({ entries: [], folders: [] }),
    myCalendars
  } as never
  return { listeners, myCalendars }
}

const push = async (listeners: Map<string, Set<(...args: unknown[]) => void>>, channel: string, payload: unknown): Promise<void> => {
  await act(async () => listeners.get(channel)?.forEach((listener) => listener(payload)))
}

describe('S78-4 本体のシート「どれがあなたのカレンダーですか」を出す時点', () => {
  beforeEach(() => { window.cockpit = undefined })

  it('未設定なら起動時に出し、「あとで」の後は会議が終わってもこの画面では聞き直さない', async () => {
    const { listeners, myCalendars } = installCockpit(status(false))
    render(<App />)
    const dialog = await screen.findByRole('dialog', { name: 'どれがあなたのカレンダーですか' })
    expect(screen.getByRole('checkbox', { name: 'tsuzuki@epistra.jp' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Tozuka (Epistra)' })).not.toBeChecked()
    await userEvent.setup().click(screen.getByRole('button', { name: 'あとで' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    const asked = myCalendars.mock.calls.length
    await push(listeners, IPC.M2R.STATUS, status(true))
    await push(listeners, IPC.M2R.STATUS, status(false))
    expect(screen.queryByRole('dialog', { name: 'どれがあなたのカレンダーですか' })).toBeNull()
    expect(myCalendars.mock.calls.length).toBe(asked)
  })

  it('会議中は出さず、会議が終わったら出す', async () => {
    const { listeners } = installCockpit(status(true))
    render(<App />)
    await screen.findByRole('button', { name: '■ 停止' })
    expect(screen.queryByRole('dialog', { name: 'どれがあなたのカレンダーですか' })).toBeNull()
    await push(listeners, IPC.M2R.STATUS, status(false))
    expect(await screen.findByRole('dialog', { name: 'どれがあなたのカレンダーですか' })).toBeInTheDocument()
  })

  it('決定済みなら出さない', async () => {
    installCockpit(status(false), ['own'])
    render(<App />)
    await waitFor(() => expect(window.cockpit?.myCalendars).toHaveBeenCalled())
    expect(screen.queryByRole('dialog', { name: 'どれがあなたのカレンダーですか' })).toBeNull()
  })
})
