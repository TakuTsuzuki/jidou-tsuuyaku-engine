/**
 * AP-94 #7 (B8): Boost 投入中の provider-effects hold は run 境界(停止/開始/非defer再起動)で必ず下りる。
 * 実体の ListenPipeline を STT/LLM/翻訳の mock で回す(listenSessionBoundary と同じ足場)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'listen-hold-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))
vi.mock('../../src/main/pipeline/stt', () => import('../helpers/listenSttMock'))
vi.mock('../../src/main/pipeline/llm', () => import('../helpers/llmMock'))
vi.mock('../../src/main/settings', () => import('../helpers/settingsMock'))
vi.mock('../../src/main/pipeline/translate/openai', () => import('../helpers/translatorMock'))
vi.mock('../../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import { resetListenSttMock } from '../helpers/listenSttMock'
import { resetLlmMock } from '../helpers/llmMock'
import { resetSettingsMock } from '../helpers/settingsMock'
import { resetTranslatorMock } from '../helpers/translatorMock'
import { ListenPipeline } from '../../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function pipeline(): ListenPipeline {
  const win = { webContents: { send: vi.fn() } } as unknown as BrowserWindow
  return new ListenPipeline(() => win)
}

describe('R9/B8 (AP-94 #7): provider-effects hold は run を跨がない', () => {
  it('hold 中に停止→次の開始で hold は下りている', async () => {
    const listen = pipeline()
    await flush()
    await listen.start({ meetingLang: 'en', myLang: 'ja' })
    listen.holdProviderEffectsUntilProcessingCommit()
    expect(listen.providerEffectsHeld()).toBe(true)
    await listen.stop()
    expect(listen.providerEffectsHeld()).toBe(false)
    await listen.start({ meetingLang: 'en', myLang: 'ja' })
    expect(listen.providerEffectsHeld()).toBe(false)
    await listen.stop()
  })

  it('非 defer の provider 再起動(Local 復帰)は listening に関係なく hold を下ろす', async () => {
    const listen = pipeline()
    await flush()
    // 停止中(listening=false)でも下りる: 停止後の restoreDefaultProcessingMode が通る経路
    listen.holdProviderEffectsUntilProcessingCommit()
    await listen.restartSttForProviderChange({ forceLocal: true })
    expect(listen.providerEffectsHeld()).toBe(false)
    // 会議中: defer 指定は hold を張り、非 defer は下ろす
    await listen.start({ meetingLang: 'en', myLang: 'ja' })
    await listen.restartSttForProviderChange({ deferAudioUntilProcessingCommit: true })
    expect(listen.providerEffectsHeld()).toBe(true)
    await listen.restartSttForProviderChange({})
    expect(listen.providerEffectsHeld()).toBe(false)
    await listen.stop()
  })
})
