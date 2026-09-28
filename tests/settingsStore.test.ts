import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/types'
import { getOpenAiApiKey, setStoredOpenAiApiKey } from '../src/main/credentials'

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

import { safeStorage } from 'electron'
import {
  loadLegacyLanguageSettings,
  loadSettings,
  parseSettingsPatch,
  saveSettings,
  scrubLegacyOpenAiApiKey
} from '../src/main/settings'
import { readOrMigratePersonalCredential, replacePersonalCredential } from '../src/main/personal/credentialStore'

describe('S2-9: settings.jsonの永続化(loadSettings/saveSettings)', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'settings-test-'))
    electronMock.encryptionAvailable = true
    setStoredOpenAiApiKey('')
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
  })

  it('ファイルがなければ既定値を返す', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
    expect(loadLegacyLanguageSettings()).toEqual({})
  })

  it('S60-6 defaults the indicator on for existing profiles and persists an explicit opt-out', () => {
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({ uiLanguage: 'zh-Hans' }))
    expect(loadSettings().showMeetingIndicator).toBe(true)
    expect(parseSettingsPatch({ showMeetingIndicator: false })).toEqual({ showMeetingIndicator: false })
    expect(parseSettingsPatch({ showMeetingIndicator: 'false' })).toBeNull()
    saveSettings({ ...loadSettings(), showMeetingIndicator: false })
    expect(loadSettings().showMeetingIndicator).toBe(false)
    expect(loadSettings().uiLanguage).toBe('zh-Hans')
  })

  it('S75-3 通話の始まりで聞くのは既定 ON。明示の OFF を保存し、壊れた値は既定へ戻す', () => {
    expect(loadSettings().meetingCallPrompt).toBe(true)
    expect(parseSettingsPatch({ meetingCallPrompt: false })).toEqual({ meetingCallPrompt: false })
    expect(parseSettingsPatch({ meetingCallPrompt: 'off' })).toBeNull()
    saveSettings({ ...loadSettings(), meetingCallPrompt: false })
    expect(loadSettings().meetingCallPrompt).toBe(false)
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({ meetingCallPrompt: 'off' }))
    expect(loadSettings().meetingCallPrompt).toBe(true)
  })

  it('S73-6(v3) カレンダー連携は既定 ON。旧既定の OFF が保存されていただけなら ON に移し、利用者が選んだ OFF は守る', () => {
    const path = join(electronMock.userDataDir, 'settings.json')
    writeFileSync(path, JSON.stringify({ calendarSync: false, uiLanguage: 'ja' }))
    expect(loadSettings()).toMatchObject({ calendarSync: true, calendarSyncDecided: false })
    expect(parseSettingsPatch({ calendarSync: false })).toEqual({ calendarSync: false, calendarSyncDecided: true })
    expect(parseSettingsPatch({ calendarSyncDecided: 'yes' })).toBeNull()
    saveSettings({ ...loadSettings(), calendarSync: false, calendarSyncDecided: true })
    expect(loadSettings()).toMatchObject({ calendarSync: false, calendarSyncDecided: true })
  })

  it('privileged SETTINGS_SET decoder rejects unknown keys, invalid layout and oversized secrets', () => {
    expect(parseSettingsPatch({ processingMode: 'local', screenShareProtection: true, confirmBeforeBoost: false }))
      .toEqual({ processingMode: 'local', screenShareProtection: true, confirmBeforeBoost: false })
    expect(parseSettingsPatch({ confirmBeforeBoost: 'false' })).toBeNull()
    expect(parseSettingsPatch({ uiLanguage: 'en' })).toEqual({ uiLanguage: 'en' })
    for (const uiLanguage of ['system', 'en', 'ja', 'zh-Hans', 'ko', 'es', 'fr', 'de', 'pt-BR']) {
      expect(parseSettingsPatch({ uiLanguage })).toEqual({ uiLanguage })
    }
    for (const uiLanguage of ['hi','id','vi','ar','ru']) expect(parseSettingsPatch({ uiLanguage })).toBeNull()
    expect(parseSettingsPatch({ uiLanguage: 'zh-Hant' })).toBeNull()
    expect(parseSettingsPatch({ processingMode: 'local', arbitraryPath: '/tmp/escape' })).toBeNull()
    expect(parseSettingsPatch({ uiLayout: { sidebarWidth: -1, sidebarVisible: true, rightWidth: 300, rightVisible: true } }))
      .toBeNull()
    expect(parseSettingsPatch({ openaiApiKey: 'x'.repeat(16_385) })).toBeNull()
    expect(parseSettingsPatch({ calendarTargetId: 'cal-work' })).toEqual({ calendarTargetId: 'cal-work' })
    expect(parseSettingsPatch({ calendarTargetId: null })).toEqual({ calendarTargetId: null })
    expect(parseSettingsPatch({ calendarTargetId: 3 })).toBeNull()
    expect(parseSettingsPatch({ calendarTargetId: 'x'.repeat(4_097) })).toBeNull()
    expect(parseSettingsPatch({ appCalendarId: 'cal-app' })).toEqual({ appCalendarId: 'cal-app' })
    expect(parseSettingsPatch({ appCalendarId: null })).toEqual({ appCalendarId: null })
    expect(parseSettingsPatch({ appCalendarId: 3 })).toBeNull()
    expect(parseSettingsPatch({ appCalendarId: 'x'.repeat(4_097) })).toBeNull()
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'original', speakers: 'me', grouping: 'turn' } }))
      .toEqual({ transcriptDisplay: { format: 'original', speakers: 'me', grouping: 'turn' } })
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'legacy', speakers: 'both', grouping: 'utterance' } })).toBeNull()
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'original', speakers: 'both', grouping: 'paragraph' } })).toBeNull()
    expect(parseSettingsPatch({ transcriptDisplay: { format: 'original', speakers: 'both' } })).toBeNull()
    expect(parseSettingsPatch({
      transcriptDisplay: { format: 'original', speakers: 'both', grouping: 'utterance', hidden: true }
    })).toBeNull()
  })

  it('S74-2(v3) calendarTargetId と appCalendarId を別の事実として永続化する', () => {
    expect(DEFAULT_SETTINGS.calendarTargetId).toBeNull()
    expect(DEFAULT_SETTINGS.appCalendarId).toBeNull()
    saveSettings({ ...DEFAULT_SETTINGS, calendarTargetId: 'cal-work', appCalendarId: 'cal-app' })
    expect(loadSettings().calendarTargetId).toBe('cal-work')
    expect(loadSettings().appCalendarId).toBe('cal-app')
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

  it('S42-2/S55: 一般設定はアトミック書込し、mainからcredential blobを作らない', () => {
    saveSettings({ ...DEFAULT_SETTINGS, openaiApiKey: 'sk-atomic-test' })
    const files = readdirSync(electronMock.userDataDir)
    expect(files).toEqual(['settings.json'])
    expect(readFileSync(join(electronMock.userDataDir, 'settings.json'), 'utf8'))
      .not.toContain('sk-atomic-test')
    expect(loadSettings().openaiApiKey).toBe('sk-atomic-test')
  })

  it('S55-4: 一般設定だけの保存はKeychain blobとhydrated keyを変更しない', () => {
    const credentialPath = join(electronMock.userDataDir, 'openai-api-key.bin')
    writeFileSync(credentialPath, 'opaque-worker-owned-ciphertext')
    setStoredOpenAiApiKey('sk-preserved')
    const before = readFileSync(credentialPath)

    saveSettings(
      { ...DEFAULT_SETTINGS, openaiApiKey: '', uiLanguage: 'en' },
      { updateOpenAiCredentialCache: false }
    )

    expect(readFileSync(credentialPath)).toEqual(before)
    expect(getOpenAiApiKey()).toBe('sk-preserved')
    expect(loadSettings({ deferOpenAiCredential: true })).toMatchObject({
      uiLanguage: 'en',
      openaiApiKey: 'sk-preserved'
    })
  })

  it('S55-4: worker移行前の一般設定保存は唯一のlegacy平文keyを消さない', () => {
    const settingsPath = join(electronMock.userDataDir, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({
      openaiApiKey: 'sk-legacy-pending-worker',
      processingMode: 'local',
      uiLanguage: 'ja'
    }))

    const deferred = loadSettings({ deferOpenAiCredential: true })
    saveSettings(
      { ...deferred, uiLanguage: 'en' },
      { updateOpenAiCredentialCache: false }
    )

    const persisted = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    expect(persisted.openaiApiKey).toBe('sk-legacy-pending-worker')
    expect(persisted.uiLanguage).toBe('en')
  })

  it('legacy plaintext API keyはworkerが暗号化後、mainが最新JSONからfieldだけ除く', () => {
    const settingsPath = join(electronMock.userDataDir, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({
      openaiApiKey: 'sk-legacy', processingMode: 'cloud'
    }))

    expect(loadSettings().openaiApiKey).toBe('')
    const migrated = readOrMigratePersonalCredential(electronMock.userDataDir, safeStorage)
    expect(migrated).toBe('sk-legacy')
    setStoredOpenAiApiKey(migrated ?? '')
    scrubLegacyOpenAiApiKey()
    expect(loadSettings().openaiApiKey).toBe('sk-legacy')
    expect(readFileSync(settingsPath, 'utf8')).not.toContain('sk-legacy')
    expect(readFileSync(join(electronMock.userDataDir, 'openai-api-key.bin'), 'utf8'))
      .not.toContain('sk-legacy')
  })

  it('AP-94: キー削除は空blobを暗号化して残さず、次回起動の未設定判定にKeychainを要求しない', () => {
    const blob = join(electronMock.userDataDir, 'openai-api-key.bin')
    replacePersonalCredential(electronMock.userDataDir, 'sk-live', safeStorage)
    expect(existsSync(blob)).toBe(true)
    replacePersonalCredential(electronMock.userDataDir, '   ', safeStorage)
    expect(existsSync(blob)).toBe(false)
    // 復号(=Keychain)なしで「未設定」に到達する
    electronMock.encryptionAvailable = false
    expect(readOrMigratePersonalCredential(electronMock.userDataDir, safeStorage)).toBeNull()
    // 冪等: 無いものを消しても例外にしない
    expect(() => replacePersonalCredential(electronMock.userDataDir, '', safeStorage)).not.toThrow()
  })

  it('S2-9/S55-5: 旧buildのprovider平文キーは読込時にsettings.jsonから除去し、メモリにも載せない', () => {
    const settingsPath = join(electronMock.userDataDir, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({
      processingMode: 'local',
      uiLanguage: 'ja',
      cartesiaApiKey: 'sk_car_legacy_value',
      deepgramApiKey: '',
      anthropicApiKey: '',
      elevenlabsApiKey: ''
    }))

    const loaded = loadSettings({ deferOpenAiCredential: true })
    expect(loaded).not.toHaveProperty('cartesiaApiKey')
    expect(loaded.uiLanguage).toBe('ja')

    const text = readFileSync(settingsPath, 'utf8')
    const persisted = JSON.parse(text) as Record<string, unknown>
    for (const dead of ['cartesiaApiKey', 'deepgramApiKey', 'anthropicApiKey', 'elevenlabsApiKey']) {
      expect(persisted).not.toHaveProperty(dead)
    }
    expect(text).not.toContain('sk_car_legacy_value')
    expect(persisted.uiLanguage).toBe('ja')
    // 除去は冪等。退避コピーもtempも残さない
    loadSettings({ deferOpenAiCredential: true })
    expect(readdirSync(electronMock.userDataDir)).toEqual(['settings.json'])
  })

  it('S2-9: UserSettingsに無いキーはsaveSettingsで書き戻さない', () => {
    const settingsPath = join(electronMock.userDataDir, 'settings.json')
    writeFileSync(settingsPath, JSON.stringify({
      uiLanguage: 'en', ttsProvider: 'cartesia', interpreterVoice: 'sonic'
    }))

    saveSettings(loadSettings({ deferOpenAiCredential: true }), { updateOpenAiCredentialCache: false })

    const persisted = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>
    expect(persisted).not.toHaveProperty('ttsProvider')
    expect(persisted).not.toHaveProperty('interpreterVoice')
    expect(persisted.uiLanguage).toBe('en')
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

  it('発言ログの3軸設定を永続化し、旧・不正値は軸ごとに既定値へ戻す', () => {
    saveSettings({
      ...DEFAULT_SETTINGS,
      transcriptDisplay: { format: 'original', speakers: 'remote', grouping: 'turn' }
    })
    expect(loadSettings().transcriptDisplay).toEqual({ format: 'original', speakers: 'remote', grouping: 'turn' })

    // S77-1: grouping を持たない旧設定は1行モード(既定)として読む
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({
      transcriptDisplay: { format: 'legacy', speakers: 'me' }
    }))
    expect(loadSettings().transcriptDisplay).toEqual({
      format: 'translated_with_original', speakers: 'me', grouping: 'utterance'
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
