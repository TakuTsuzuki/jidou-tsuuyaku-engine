import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/types'

const electronMock = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir }
}))

import { loadLegacyLanguageSettings, loadSettings, saveSettings } from '../src/main/settings'

describe('S2-9: settings.jsonの永続化(loadSettings/saveSettings)', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'settings-test-'))
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
  })

  it('ファイルがなければ既定値を返す', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    expect(loadLegacyLanguageSettings()).toEqual({})
  })

  it('旧言語migrationは実ファイルの明示キーだけを読み、既定値をlegacyと誤認しない', () => {
    writeFileSync(
      join(electronMock.userDataDir, 'settings.json'),
      JSON.stringify({ myLang: 'ja', meetingLang: 'auto', unrelated: 'ignore' })
    )
    expect(loadLegacyLanguageSettings()).toEqual({ myLang: 'ja', meetingLang: 'auto' })
  })

  it('壊れたJSONは既定値へフォールバックする', () => {
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), '{broken json')
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
  })

  it('保存→読込のラウンドトリップ(meetingBrief含む)+0600権限', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      openaiApiKey: 'sk-test',
      myLang: 'en' as const,
      meetingBrief: {
        agenda: '議題A',
        participants: 'X, Y',
        myRole: '',
        glossary: [{ term: 'LLM', translation: '大規模言語モデル' }]
      }
    }
    saveSettings(settings)

    expect(loadSettings()).toEqual(settings)
    const mode = statSync(join(electronMock.userDataDir, 'settings.json')).mode & 0o777
    expect(mode).toBe(0o600)
    // saveSettingsはprocess.envへも反映する(GUI設定 > .env)
    expect(process.env.OPENAI_API_KEY).toBe('sk-test')
  })

  it('旧形式(fnHotkey: boolean)からpttKeyへ移行する', () => {
    writeFileSync(
      join(electronMock.userDataDir, 'settings.json'),
      JSON.stringify({ fnHotkey: false })
    )
    expect(loadSettings().pttKey).toBe('none')

    writeFileSync(
      join(electronMock.userDataDir, 'settings.json'),
      JSON.stringify({ fnHotkey: true })
    )
    expect(loadSettings().pttKey).toBe('fn')
  })

  it('古いsettings.jsonに新項目がなくても既定値で補完する', () => {
    writeFileSync(
      join(electronMock.userDataDir, 'settings.json'),
      JSON.stringify({ myLang: 'zh' })
    )
    const loaded = loadSettings()
    expect(loaded.myLang).toBe('zh')
    expect(loaded.meetingBrief).toEqual(DEFAULT_SETTINGS.meetingBrief)
  })
})
