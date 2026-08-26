import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/types'
import { getOpenAiApiKey } from '../src/main/credentials'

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

  it('S42-2: 壊れたJSONは原本を退避してから既定値へフォールバックする(キーを黙って消さない)', () => {
    // 旧実装はparse失敗を握り潰して既定値を返し、次のsaveSettingsが
    // APIキー入りの原本を空キーの既定値で上書きしていた(恒久消去)
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), '{broken "openaiApiKey"')
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    const backups = readdirSync(electronMock.userDataDir).filter((f) =>
      f.startsWith('settings.json.corrupt-')
    )
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(electronMock.userDataDir, backups[0]), 'utf8')).toBe(
      '{broken "openaiApiKey"'
    )
    // 退避はrename(原本は残らない)。2回目のloadは通常のfresh扱いで退避を増やさない
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    expect(
      readdirSync(electronMock.userDataDir).filter((f) => f.startsWith('settings.json.corrupt-'))
    ).toHaveLength(1)
  })

  it('S42-2: saveSettingsはアトミック書込で一時ファイルを残さない', () => {
    saveSettings({ ...DEFAULT_SETTINGS, openaiApiKey: 'sk-atomic-test' })
    const files = readdirSync(electronMock.userDataDir)
    expect(files).toEqual(['settings.json'])
    expect(loadSettings().openaiApiKey).toBe('sk-atomic-test')
  })

  it('言語設定V2: saveSettings後のsettings.jsonにlegacy言語フィールドを含めない', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      openaiApiKey: 'sk-language-v2-test',
      myLang: 'ko',
      meetingLang: 'zh'
    } as typeof DEFAULT_SETTINGS & { myLang: string; meetingLang: string })

    const persisted = JSON.parse(
      readFileSync(join(electronMock.userDataDir, 'settings.json'), 'utf8')
    ) as Record<string, unknown>
    expect(persisted).not.toHaveProperty('myLang')
    expect(persisted).not.toHaveProperty('meetingLang')
  })

  it('保存→読込のラウンドトリップ(meetingBrief含む)+0600権限', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      openaiApiKey: 'sk-test',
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
    // S39: 保存値はcredentials境界へ反映し、process.envへは書き戻さない
    expect(getOpenAiApiKey()).toBe('sk-test')
    expect(process.env.OPENAI_API_KEY).toBeUndefined()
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

  it('古いsettings.jsonのlegacy言語フィールドは読み捨て、新項目を既定値で補完する', () => {
    writeFileSync(
      join(electronMock.userDataDir, 'settings.json'),
      JSON.stringify({ myLang: 'zh' })
    )
    const loaded = loadSettings()
    expect(loaded).not.toHaveProperty('myLang')
    expect(loaded).not.toHaveProperty('meetingLang')
    expect(loaded.meetingBrief).toEqual(DEFAULT_SETTINGS.meetingBrief)
  })
})
