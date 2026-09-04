import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/types'
import { getOpenAiApiKey } from '../src/main/credentials'

const electronMock = vi.hoisted(() => ({
  userDataDir: '',
  encryptionAvailable: true
}))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  safeStorage: {
    isEncryptionAvailable: () => electronMock.encryptionAvailable,
    encryptString: (value: string) => Buffer.from(
      `encrypted:${Buffer.from(value, 'utf8').toString('base64')}`,
      'utf8'
    ),
    decryptString: (value: Buffer) => {
      const text = value.toString('utf8')
      if (!text.startsWith('encrypted:')) throw new Error('cipher invalid')
      return Buffer.from(text.slice('encrypted:'.length), 'base64').toString('utf8')
    }
  }
}))

import { loadLegacyLanguageSettings, loadSettings, parseSettingsPatch, saveSettings } from '../src/main/settings'

describe('S2-9: settings.jsonの永続化(loadSettings/saveSettings)', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'settings-test-'))
    electronMock.encryptionAvailable = true
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
  })

  it('ファイルがなければ既定値を返す', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    expect(loadLegacyLanguageSettings()).toEqual({})
  })

  it('privileged SETTINGS_SET decoder rejects unknown keys, invalid layout and oversized secrets', () => {
    expect(parseSettingsPatch({ processingMode: 'local', screenShareProtection: true, confirmBeforeBoost: false }))
      .toEqual({ processingMode: 'local', screenShareProtection: true, confirmBeforeBoost: false })
    expect(parseSettingsPatch({ confirmBeforeBoost: 'false' })).toBeNull()
    expect(parseSettingsPatch({ uiLanguage: 'en' })).toEqual({ uiLanguage: 'en' })
    expect(parseSettingsPatch({ uiLanguage: 'fr' })).toBeNull()
    expect(parseSettingsPatch({ processingMode: 'local', arbitraryPath: '/tmp/escape' })).toBeNull()
    expect(parseSettingsPatch({ uiLayout: { sidebarWidth: -1, sidebarVisible: true, rightWidth: 300, rightVisible: true } }))
      .toBeNull()
    expect(parseSettingsPatch({ openaiApiKey: 'x'.repeat(16_385) })).toBeNull()
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'original', speakers: 'me' } }))
      .toEqual({ transcriptDisplay: { format: 'original', speakers: 'me' } })
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'legacy', speakers: 'both' } })).toBeNull()
    expect(parseSettingsPatch({
      transcriptDisplay: { format: 'original', speakers: 'both', hidden: true }
    })).toBeNull()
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
    expect(files).toEqual(['openai-api-key.bin', 'settings.json'])
    expect(readFileSync(join(electronMock.userDataDir, 'settings.json'), 'utf8'))
      .not.toContain('sk-atomic-test')
    expect(readFileSync(join(electronMock.userDataDir, 'openai-api-key.bin'), 'utf8'))
      .not.toContain('sk-atomic-test')
    expect(loadSettings().openaiApiKey).toBe('sk-atomic-test')
  })

  it('legacy plaintext API keyをsafeStorageへ一度だけ移し、settings.jsonから除く', () => {
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({
      openaiApiKey: 'sk-legacy', processingMode: 'cloud'
    }))

    expect(loadSettings().openaiApiKey).toBe('sk-legacy')
    expect(readFileSync(join(electronMock.userDataDir, 'settings.json'), 'utf8'))
      .not.toContain('sk-legacy')
    expect(readFileSync(join(electronMock.userDataDir, 'openai-api-key.bin'), 'utf8'))
      .not.toContain('sk-legacy')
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

  it('発言ログの2軸設定を永続化し、旧・不正値は軸ごとに既定値へ戻す', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      transcriptDisplay: { format: 'original', speakers: 'remote' }
    })
    expect(loadSettings().transcriptDisplay).toEqual({ format: 'original', speakers: 'remote' })

    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({
      transcriptDisplay: { format: 'legacy', speakers: 'me' }
    }))
    expect(loadSettings().transcriptDisplay).toEqual({
      format: 'translated_with_original', speakers: 'me'
    })
  })

  it('アプリ表示言語は会議言語とは別に永続化する', () => {
    saveSettings({ ...DEFAULT_SETTINGS, uiLanguage: 'en' })
    expect(loadSettings().uiLanguage).toBe('en')
    expect(loadLegacyLanguageSettings()).toEqual({})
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
