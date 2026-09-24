import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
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
// 字幕翻訳は常に端末内 Apple(S69-2)。本物の翻訳ヘルパーを起動しない(新しいノートの境界は訳の排水を待つ=L13)
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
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

import { listenSessions, resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'
import { getHistorySession } from '../src/main/history'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function newPipeline(send = vi.fn()): ListenPipeline {
  const win = { webContents: { send } } as unknown as BrowserWindow
  return new ListenPipeline(() => win)
}

/** 50ms相当のPCM16無音フレーム */
function silentFrame(): ArrayBuffer {
  return new Int16Array(800).buffer
}

function pushCapturedMyAudio(pipeline: ListenPipeline, frame: ArrayBuffer): void {
  pipeline.pushMyRawAudio(frame)
  pipeline.pushMyAudio(frame)
}

function wavFiles(sessionDir: string): string[] {
  const audioDir = join(sessionDir, 'audio')
  if (!existsSync(audioDir)) return []
  return readdirSync(audioDir).filter((f) => f.endsWith('.wav'))
}

function descendantFiles(directory: string, prefix = ''): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = join(prefix, entry.name)
    return entry.isDirectory()
      ? descendantFiles(join(directory, entry.name), relative)
      : [relative]
  })
}

function authorize(pipeline: ListenPipeline): Promise<void> {
  const meetingId = pipeline.currentMeetingId()
  if (!meetingId) throw new Error('test meeting missing')
  return pipeline.setRecordingEnabled(true, {
    policyVersion: 'recording-v1',
    attestedAt: new Date().toISOString(),
    meetingId
  })
}

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  delete process.env.JIDO_DEBUG
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('S47-1: 録音は既定オフ(文字起こし・議事録アプリが基本形)', () => {
  it('設定で録音機能が利用可能でもsession opt-in前の表示は録音OFFを明示する', async () => {
    const send = vi.fn()
    const pipeline = newPipeline(send)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const emitted = JSON.stringify(send.mock.calls)
    expect(emitted).toContain('recording-off-preparing')
    expect(emitted).not.toContain('recording-on-preparing')
    await pipeline.stop()
  })

  it('オプトインなしのセッションでは音声WAVを一切残さない(文字起こしは残る)', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    const dir = pipeline.currentSessionDir()
    expect(dir).toBeTruthy()
    await pipeline.stop()
    expect(wavFiles(dir!)).toEqual([])
    // 会議フォルダ(文字起こし・議事録の保存先)は録音オフでも開設される
    expect(existsSync(dir!)).toBe(true)
  })

  it('JIDO_DEBUG=1でもauthorizationなしのproduction pipelineはraw WAV/debug JSONLを開かない', async () => {
    process.env.JIDO_DEBUG = '1'
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    const dir = pipeline.currentSessionDir()!
    await pipeline.stop()

    const files = descendantFiles(dir)
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    expect(files.filter((file) => file.endsWith('.wav'))).toEqual([])
    expect(files.filter((file) => /(?:^|\/)dbg-.*\.jsonl$/u.test(file))).toEqual([])
  })

  it('録音オフの間はaiチャンネルの書き込み先も供給しない', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.aiAudioTarget()).toBeNull()
    await authorize(pipeline)
    expect(pipeline.aiAudioTarget()).not.toBeNull()
    await pipeline.stop()
  })
})

describe('S47-2: 明示的にオンにしたセッションだけ録音が残る', () => {
  it('meeting-bound authorizationなしでは開始前にオンへ倒せない', async () => {
    const pipeline = newPipeline()
    await flush()
    await expect(pipeline.setRecordingEnabled(true)).rejects.toThrow('recording_authorization_required')
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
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
    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    await pipeline.stop()
    expect(wavFiles(dir!).length).toBeGreaterThan(0)
  })

  it('S64: mic録音はAEC前raw、me STTはAEC後processedを受け取る', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await authorize(pipeline)
    const processed = new Int16Array(800)
    const raw = new Int16Array(800)
    raw.fill(1_234)
    pipeline.pushMyRawAudio(raw.buffer)
    pipeline.pushMyAudio(processed.buffer)
    const dir = pipeline.currentSessionDir()!
    expect(listenSessions[1].sendAudio).toHaveBeenCalledOnce()
    expect(listenSessions[1].sendAudio.mock.calls[0][0]).toEqual(Buffer.from(processed.buffer))
    await pipeline.stop()

    const mic = wavFiles(dir).find((file) => file.startsWith('mic-consent'))
    expect(mic).toBeTruthy()
    const wav = readFileSync(join(dir, 'audio', mic!))
    expect(wav.subarray(-raw.byteLength)).toEqual(Buffer.from(raw.buffer))
  })

  it('S64/S47: 同意前captureの遅着AEC callbackを同意後WAVへ書かない', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    const beforeConsentRaw = new Int16Array(800)
    const beforeConsentProcessed = new Int16Array(800)
    const afterConsentRaw = new Int16Array(800)
    const afterConsentProcessed = new Int16Array(800)
    beforeConsentRaw.fill(1_111)
    beforeConsentProcessed.fill(3_333)
    afterConsentRaw.fill(2_222)
    afterConsentProcessed.fill(4_444)

    // capture時はOFF。その後ONになっても、遅着processedからrawを録り直さない。
    pipeline.pushMyRawAudio(beforeConsentRaw.buffer)
    await authorize(pipeline)
    pipeline.pushMyAudio(beforeConsentProcessed.buffer)
    pipeline.pushMyRawAudio(afterConsentRaw.buffer)
    pipeline.pushMyAudio(afterConsentProcessed.buffer)
    const dir = pipeline.currentSessionDir()!

    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(2)
    expect(listenSessions[1].sendAudio.mock.calls[0][0])
      .toEqual(Buffer.from(beforeConsentProcessed.buffer))
    expect(listenSessions[1].sendAudio.mock.calls[1][0])
      .toEqual(Buffer.from(afterConsentProcessed.buffer))
    await pipeline.stop()

    const mic = wavFiles(dir).find((file) => file.startsWith('mic-consent'))
    expect(mic).toBeTruthy()
    const wav = readFileSync(join(dir, 'audio', mic!))
    const dataBytes = wav.readUInt32LE(40)
    expect(dataBytes).toBe(afterConsentRaw.byteLength)
    expect(wav.subarray(44, 44 + dataBytes)).toEqual(Buffer.from(afterConsentRaw.buffer))
  })

  it('会議の途中でオフにすると、以後の音声は書かれない(書いた分は残る)', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    await pipeline.setRecordingEnabled(false)
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    expect(pipeline.aiAudioTarget()).toBeNull()
    await pipeline.stop()
  })

  it('同一meetingのOFF→ONはmonotonic consent partで旧remote/mic WAVを非破壊保存する', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    const dir = pipeline.currentSessionDir()!

    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    await pipeline.setRecordingEnabled(false)
    const firstRemote = wavFiles(dir).find((file) => file.startsWith('remote-consent01'))
    const firstMic = wavFiles(dir).find((file) => file.startsWith('mic-consent01'))
    expect(firstRemote).toBeTruthy()
    expect(firstMic).toBeTruthy()
    const remoteBefore = readFileSync(join(dir, 'audio', firstRemote!))
    const micBefore = readFileSync(join(dir, 'audio', firstMic!))

    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    await pipeline.setRecordingEnabled(false)

    expect(readFileSync(join(dir, 'audio', firstRemote!))).toEqual(remoteBefore)
    expect(readFileSync(join(dir, 'audio', firstMic!))).toEqual(micBefore)
    expect(wavFiles(dir).filter((file) => file.startsWith('remote-consent'))).toEqual([
      'remote-consent01.wav', 'remote-consent02.wav'
    ])
    expect(wavFiles(dir).filter((file) => file.startsWith('mic-consent'))).toEqual([
      'mic-consent01.wav', 'mic-consent02.wav'
    ])
    await pipeline.stop()
  })
})

describe('S47-3: 録音トグルはセッション単位(停止で毎回オフへ戻る)', () => {
  it('前セッションでオンでも、次のセッションは改めてオンにしない限り録音しない', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    await pipeline.stop()
    expect(pipeline.getStatus().recordingEnabled).toBe(false)

    // S72: 停止→開始は同じノートの再開。前runのWAV(consent01)は残るが、再opt-inまで新しいWAVは作らない
    const firstRunWavs = wavFiles(pipeline.currentSessionDir()!)
    expect(firstRunWavs).toEqual(['remote-consent01.wav'])
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    pipeline.pushAudio(silentFrame())
    const dir = pipeline.currentSessionDir()
    await pipeline.stop()
    expect(wavFiles(dir!)).toEqual(firstRunWavs)
  })

  it('thread resetは新meetingの録音を必ずOFFへ戻し、再opt-inまでWAVを作らない', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await authorize(pipeline)
    pipeline.pushAudio(silentFrame())
    const oldDir = pipeline.currentSessionDir()!

    await pipeline.resetThread(`${Date.now()}-reset`)
    expect(pipeline.getStatus().recordingEnabled).toBe(false)
    const newDir = pipeline.currentSessionDir()!
    expect(newDir).not.toBe(oldDir)
    pipeline.pushAudio(silentFrame())
    pushCapturedMyAudio(pipeline, silentFrame())
    await pipeline.stop()

    expect(wavFiles(oldDir).length).toBeGreaterThan(0)
    expect(wavFiles(newDir)).toEqual([])
  })
})

describe('P20: terminal finalization is visible in persisted products', () => {
  it('failed stop is folded into history and prepended to generated minutes', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    const dir = pipeline.currentSessionDir()!
    const stamp = basename(dir)
    listenSessions[0].emit({
      utteranceId: 'persist-terminal-failure', text: '終了結果の保存テスト',
      isFinal: true, lang: 'zh', startMs: 0, endMs: 500
    })
    await flush()
    listenSessions[0].flush.mockRejectedValueOnce(new Error('terminal-stt-error'))

    const status = await pipeline.stop()
    expect(status.lastMeetingOutcome?.kind).toBe('failed')
    expect(getHistorySession(stamp)?.finalization?.kind).toBe('failed')
    await vi.waitFor(() => expect(existsSync(join(dir, 'minutes.md'))).toBe(true))
    expect(readFileSync(join(dir, 'minutes.md'), 'utf8')).toContain('会議終了処理: 失敗')
  })

  it('L13(監査 2026-09-24): 会議中の「新しいノート」で閉じた旧ノートも、境界の終端確定の失敗を履歴と議事録に残す', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    const dir = pipeline.currentSessionDir()!
    const stamp = basename(dir)
    listenSessions[0].emit({
      utteranceId: 'boundary-terminal-failure', text: '境界の終端確定テスト',
      isFinal: true, lang: 'zh', startMs: 0, endMs: 500
    })
    await flush()
    listenSessions[0].flush.mockRejectedValueOnce(new Error('terminal-stt-error'))

    await pipeline.resetThread(`${Date.now()}-reset`)
    expect(getHistorySession(stamp)?.finalization?.kind).toBe('failed')
    await vi.waitFor(() => expect(existsSync(join(dir, 'minutes.md'))).toBe(true))
    expect(readFileSync(join(dir, 'minutes.md'), 'utf8')).toContain('会議終了処理: 失敗')
    await pipeline.stop()
  })

  it('L13 negative control: 境界の終端確定が成功した旧ノートは完了として残す', async () => {
    const pipeline = newPipeline()
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    const dir = pipeline.currentSessionDir()!
    const stamp = basename(dir)
    listenSessions[0].emit({
      utteranceId: 'boundary-terminal-ok', text: '境界の終端確定テスト',
      isFinal: true, lang: 'zh', startMs: 0, endMs: 500
    })
    await flush()

    await pipeline.resetThread(`${Date.now()}-reset`)
    expect(getHistorySession(stamp)?.finalization?.kind).toBe('complete')
    await vi.waitFor(() => expect(existsSync(join(dir, 'minutes.md'))).toBe(true))
    expect(readFileSync(join(dir, 'minutes.md'), 'utf8')).not.toContain('会議終了処理')
    await pipeline.stop()
  })
})

