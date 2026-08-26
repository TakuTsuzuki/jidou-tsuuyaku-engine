import { beforeEach, describe, expect, it, vi } from 'vitest'

const fakes = vi.hoisted(() => ({
  generateMeetingTitle: vi.fn(),
  loadPreferences: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/language-preferences-auto-title' }
}))

vi.mock('../src/main/history', () => ({
  autoTitleMigrationDone: () => false,
  markAutoTitleMigrationDone: vi.fn(),
  setAutoTitle: () => true,
  transcriptOf: () => [{
    id: 'segment-1',
    speaker: 'S1',
    lang: 'en',
    text: 'Quarterly planning',
    isFinal: true,
    startMs: 0
  }],
  untitledStamps: () => ['meeting-20260826-090000']
}))

vi.mock('../src/main/ipcSend', () => ({ sendToWindow: vi.fn() }))
vi.mock('../src/main/pipeline/llm', () => ({ getLlm: async () => ({ fake: 'llm' }) }))
vi.mock('../src/main/pipeline/minutes/TitleGenerator', () => ({
  generateMeetingTitle: fakes.generateMeetingTitle
}))
vi.mock('../src/main/settings', () => ({
  loadSettings: () => ({
    meetingBrief: { agenda: '', participants: '', myRole: '', glossary: [] },
    myLang: 'ja'
  })
}))
vi.mock('../src/main/language/LanguagePreferencesStore', () => ({
  loadPersistedLanguagePreferencesV2: fakes.loadPreferences
}))

import { migrateMeetingTitles } from '../src/main/autoTitleMigration'

describe('Language Settings V2: auto title migration language source', () => {
  beforeEach(() => {
    fakes.generateMeetingTitle.mockReset().mockResolvedValue('四半期計画')
    fakes.loadPreferences.mockReset().mockResolvedValue({
      schemaVersion: 2,
      revision: 7,
      selfLanguage: 'zh-Hans',
      otherLanguage: 'en',
      selfLanguageSource: 'user',
      v1MtimeAtMigration: null
    })
  })

  it('uses the V2 self language when naming legacy meetings', async () => {
    await migrateMeetingTitles(() => null)

    expect(fakes.generateMeetingTitle).toHaveBeenCalledTimes(1)
    expect(fakes.generateMeetingTitle.mock.calls[0]?.[3]).toBe('zh')
  })
})
