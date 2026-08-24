import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'recording-optin-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/inkdown', () => ({
  inkdownStatus: () => ({ available: false, vaultPath: null }),
  saveMinutesToFolder: vi.fn(),
  saveMinutesToInkdown: vi.fn()
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import { resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function newPipeline(): ListenPipeline {
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  return new ListenPipeline(() => win)
}

/** 50ms相当のPCM16無音フレーム */
function silentFrame(): ArrayBuffer {
  return new Int16Array(800).buffer
}

function wavFiles(sessionDir: string): string[] {
  const audioDir = join(sessionDir, 'audio')
  if (!existsSync(audioDir)) return []
  return readdirSync(audioDir).filter((f) => f.endsWith('.wav'))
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

describe('S47-1: 録音は既定オフ(文字起こし・議事録アプリが基本形)', () => {
  it('オプトインなしのセッションでは音声WAVを一切残さない(文字起こしは残る)', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    pipeline.pushAudio(silentFrame())
    pipeline.pushMyAudio(silentFrame())
    const dir = pipeline.currentSessionDir()
    expect(dir).toBeTruthy()
    await pipeline.stop()
    expect(wavFiles(dir!)).toEqual([])
    // 会議フォルダ(文字起こし・議事録の保存先)は録音オフでも開設される
    expect(existsSync(dir!)).toBe(true)
  })

  it('録音オフの間はaiチャンネルの書き込み先も供給しない', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.aiAudioTarget()).toBeNull()
    pipeline.setRecordingEnabled(true)
    expect(pipeline.aiAudioTarget()).not.toBeNull()
    await pipeline.stop()
  })
})

describe('S47-2: 明示的にオンにしたセッションだけ録音が残る', () => {
  it('開始前にオンへ倒すと、そのセッションはremote/micを録音する', async () => {
    const pipeline = newPipeline()
    await flush()
    pipeline.setRecordingEnabled(true)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(true)
    pipeline.pushAudio(silentFrame())
    pipeline.pushMyAudio(silentFrame())
    const dir = pipeline.currentSessionDir()
    await pipeline.stop()
    const files = wavFiles(dir!)
    expect(files.some((f) => f.startsWith('remote'))).toBe(true)
    expect(files.some((f) => f.startsWith('mic'))).toBe(true)
  })

  it('会議の途中でオンにすると、その時点から録音が始まる(許可を得てから録る)', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(silentFrame()) // 許可前の音声
    const dir = pipeline.currentSessionDir()
    pipeline.setRecordingEnabled(true)
    pipeline.pushAudio(silentFrame())
    pipeline.pushMyAudio(silentFrame())
    await pipeline.stop()
    expect(wavFiles(dir!).length).toBeGreaterThan(0)
  })

  it('会議の途中でオフにすると、以後の音声は書かれない(書いた分は残る)', async () => {
    const pipeline = newPipeline()
    await flush()
    pipeline.setRecordingEnabled(true)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(silentFrame())
    pipeline.setRecordingEnabled(false)
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    expect(pipeline.aiAudioTarget()).toBeNull()
    await pipeline.stop()
  })
})

describe('S47-3: 録音トグルはセッション単位(停止で毎回オフへ戻る)', () => {
  it('前セッションでオンでも、次のセッションは改めてオンにしない限り録音しない', async () => {
    const pipeline = newPipeline()
    await flush()
    pipeline.setRecordingEnabled(true)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(silentFrame())
    await pipeline.stop()
    expect(pipeline.getStatus().recordingEnabled).toBe(false)

    pipeline.setSessionStamp(`${Date.now()}-second`)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    pipeline.pushAudio(silentFrame())
    const dir = pipeline.currentSessionDir()
    await pipeline.stop()
    expect(wavFiles(dir!)).toEqual([])
  })
})
