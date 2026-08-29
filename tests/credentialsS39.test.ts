import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DEFAULT_SETTINGS } from '@shared/types'

const electronMock = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8')
  }
}))

import {
  configureOpenAiCredentials,
  getOpenAiApiKey
} from '../src/main/credentials'
import { saveSettings } from '../src/main/settings'

const MAIN_ROOT = join(process.cwd(), 'src/main')

function listTypeScriptFiles(dir = MAIN_ROOT): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listTypeScriptFiles(path))
    else if (/\.tsx?$/.test(entry.name)) files.push(path)
  }
  return files
}

describe('S39 provider credentialの単一取得口', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'credentials-test-'))
    delete process.env.OPENAI_API_KEY
    configureOpenAiCredentials({ relayConfigured: false })
  })

  afterEach(() => {
    delete process.env.OPENAI_API_KEY
    configureOpenAiCredentials({ relayConfigured: false })
  })

  it('relay構成では無関係な設定保存後もprovider keyを返さない', () => {
    process.env.OPENAI_API_KEY = 'legacy-env-key'
    configureOpenAiCredentials({ relayConfigured: true })

    saveSettings({
      ...DEFAULT_SETTINGS,
      openaiApiKey: 'legacy-personal-key',
      minutesFolder: '/tmp/meeting-minutes'
    })

    expect(getOpenAiApiKey()).toBeNull()
    expect(process.env.OPENAI_API_KEY).toBe('legacy-env-key')
  })

  it('Personal構成では保存設定をenvより優先して返す', () => {
    process.env.OPENAI_API_KEY = 'development-env-key'
    saveSettings({ ...DEFAULT_SETTINGS, openaiApiKey: 'saved-personal-key' })

    expect(getOpenAiApiKey()).toBe('saved-personal-key')
  })

  it('process.env.OPENAI_API_KEYの参照はcredentials.tsだけに閉じている', () => {
    const offenders = listTypeScriptFiles()
      .filter((path) => relative(MAIN_ROOT, path) !== 'credentials.ts')
      .filter((path) => readFileSync(path, 'utf8').includes('process.env.OPENAI_API_KEY'))
      .map((path) => relative(MAIN_ROOT, path))
      .sort()

    expect(offenders).toEqual([])
  })
})
