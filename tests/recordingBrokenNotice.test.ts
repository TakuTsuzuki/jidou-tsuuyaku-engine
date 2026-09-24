import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { AppStatus } from '@shared/types'
import { operationalNoticeText } from '@shared/uiMessages'
import type { RecorderChunkHooks } from '../src/main/pipeline/capture/recorder'

/**
 * S52-15: 録音書込失敗・会議ログ書込失敗の可視化(listen側の配線)。
 * MeetingRecorderのonBroken(書込失敗でbroken遷移した瞬間に1回)と、
 * MeetingLogWriter/AudioLogWriterのonWriteError(失敗episodeの初回に1回)を
 * 既存のユーザー通知経路(announceMessage→STATUS)へ配線する。
 * 明示オプトインした録音・会議ログが無言で欠けるのを防ぐ(録音は補助機能のまま=
 * パイプラインは止めない)。
 */

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'recording-broken-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

const captured = vi.hoisted(() => ({
  recorders: [] as Array<{ prefix?: string; hooks?: RecorderChunkHooks }>,
  writeErrorHandlers: [] as Array<(error: unknown) => void>,
  reset(): void {
    this.recorders.length = 0
    this.writeErrorHandlers.length = 0
  }
}))

vi.mock('../src/main/pipeline/capture/recorder', () => ({
  MeetingRecorder: class {
    push = vi.fn()
    stop = vi.fn().mockResolvedValue(undefined)
    constructor(_dir: string, _opts: unknown, prefix?: string, hooks?: RecorderChunkHooks) {
      captured.recorders.push({ prefix, hooks })
    }
  }
}))

vi.mock('../src/main/sessionLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/sessionLog')>()
  const capture = (options?: { onWriteError?: (error: unknown) => void }): void => {
    if (options?.onWriteError) captured.writeErrorHandlers.push(options.onWriteError)
  }
  return {
    ...actual,
    MeetingLogWriter: class extends actual.MeetingLogWriter {
      constructor(
        filePath: string,
        flushMs?: number,
        nowPerf?: () => number,
        options?: { onWriteError?: (error: unknown) => void }
      ) {
        super(filePath, flushMs, nowPerf, options)
        capture(options)
      }
    },
    AudioLogWriter: class extends actual.AudioLogWriter {
      constructor(
        filePath: string,
        flushMs?: number,
        nowPerf?: () => number,
        options?: { onWriteError?: (error: unknown) => void }
      ) {
        super(filePath, flushMs, nowPerf, options)
        capture(options)
      }
    }
  }
})

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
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

function statusMessages(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.STATUS)
    .map(([, payload]) => {
      const value = payload as AppStatus
      return value.notice ? operationalNoticeText(value.notice.messageId, 'ja') : value.message
    })
    .filter((m): m is string => typeof m === 'string')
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

describe('S52-15 録音・会議ログ書込失敗の可視化', () => {
  let send: ReturnType<typeof vi.fn>
  let pipeline: ListenPipeline

  beforeEach(async () => {
    captured.reset()
    resetListenSttMock()
    resetLlmMock({ local: false, label: 'test-llm' })
    resetSettingsMock()
    resetTranslatorMock()
    send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
  })

  afterEach(async () => {
    await pipeline.stop()
    vi.clearAllMocks()
  })

  it('録音器のonBrokenが配線され、書込失敗で1回ユーザーへ通知される', async () => {
    await authorize(pipeline)
    expect(captured.recorders.length).toBe(2) // remote + mic
    for (const recorder of captured.recorders) {
      expect(recorder.hooks?.onBroken).toBeTypeOf('function')
    }
    captured.recorders[0].hooks?.onBroken?.(new Error('ENOSPC: no space left on device'))
    const notices = statusMessages(send).filter((m) => m.includes('録音の書き込みに失敗'))
    expect(notices.length).toBe(1)
    expect(notices[0]).toContain('文字起こしは継続します')
  })

  it('両チャンネルが壊れても通知は会議ごとに1回だけ', async () => {
    await authorize(pipeline)
    captured.recorders[0].hooks?.onBroken?.(new Error('ENOSPC'))
    captured.recorders[1].hooks?.onBroken?.(new Error('ENOSPC'))
    expect(statusMessages(send).filter((m) => m.includes('録音の書き込みに失敗')).length).toBe(1)
  })

  it('会議ログ(segments/audio jsonl)のonWriteErrorが配線され、初回1回だけ通知される', async () => {
    // openMeetingLogがMeetingLogWriterとAudioLogWriterの両方へonWriteErrorを渡している
    expect(captured.writeErrorHandlers.length).toBe(2)
    captured.writeErrorHandlers[0](new Error('ENOSPC: no space left on device'))
    captured.writeErrorHandlers[1](new Error('ENOSPC: no space left on device'))
    const notices = statusMessages(send).filter((m) => m.includes('会議ログの書き込みに失敗'))
    expect(notices.length).toBe(1)
    expect(notices[0]).toContain('ディスク容量')
  })
})
