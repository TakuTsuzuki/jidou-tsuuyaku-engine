import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { AppStatus } from '@shared/types'
import { operationalNoticeText } from '@shared/uiMessages'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))

import { ListenPipeline } from '../src/main/listen'
import { config } from '../src/main/config'

/**
 * S40-1(AP-26): 取込chの健全性監視と自己修復。
 *
 * 実地事故2026-08-20: (1)相手ch(タップ)は誰も話していない15秒で
 * 「会議音声が届いていません」を出し、音が戻っても会議終了まで画面に残った。
 * (2)ヘルパーが生きたまま無音を流し続ける故障はexitしないため、
 * systemTap内の再起動機構では救えない。
 */

const FRAME_SAMPLES = 800 // 50ms @ 16kHz
const silent = (): ArrayBuffer => new Int16Array(FRAME_SAMPLES).buffer as ArrayBuffer
const voiced = (): ArrayBuffer => {
  const pcm = new Int16Array(FRAME_SAMPLES)
  pcm.fill(3_000)
  return pcm.buffer as ArrayBuffer
}
const FRAMES_PER_WINDOW = config.captureHealth.remoteSilentWindowMs / 50

function messages(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.STATUS)
    .map(([, patch]) => {
      const status = patch as AppStatus
      return status.notice ? operationalNoticeText(status.notice.messageId, 'ja') : status.message
    })
    .filter((m): m is string => typeof m === 'string')
}

function makePipeline(): {
  pipeline: ListenPipeline
  send: ReturnType<typeof vi.fn>
  repair: ReturnType<typeof vi.fn>
} {
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  const pipeline = new ListenPipeline(() => win)
  const repair = vi.fn()
  pipeline.setRemoteRepair(repair)
  return { pipeline, send, repair }
}

const pushSilentWindows = (pipeline: ListenPipeline, windows: number): void => {
  for (let w = 0; w < windows; w++) {
    for (let i = 0; i < FRAMES_PER_WINDOW; i++) pipeline.pushAudio(silent())
  }
}

describe('S40-1 相手ch(タップ)の無音監視と自己修復', () => {
  it('会議の自然な沈黙(マイク警告窓と同じ15秒)では警告しない', () => {
    const { pipeline, send } = makePipeline()
    for (let i = 0; i < 15_000 / 50; i++) pipeline.pushAudio(silent())
    expect(messages(send).some((m) => m.includes('会議音声が届いていません'))).toBe(false)
  })

  it('無音窓に到達したら一度だけ警告する(窓ごとに文面を積まない)', () => {
    const { pipeline, send } = makePipeline()
    pushSilentWindows(pipeline, 2)
    const warned = messages(send).filter((m) => m.includes('会議音声が届いていません'))
    expect(warned).toHaveLength(1)
  })

  it('無音窓が閾値本数続いたらタップの張り替えを要求する(上限まで)', () => {
    const { pipeline, send, repair } = makePipeline()
    const { remoteRepairAfterWindows, maxRemoteRepairs } = config.captureHealth
    pushSilentWindows(pipeline, remoteRepairAfterWindows)
    expect(repair).toHaveBeenCalledTimes(1)

    pushSilentWindows(pipeline, remoteRepairAfterWindows * (maxRemoteRepairs + 2))
    expect(repair).toHaveBeenCalledTimes(maxRemoteRepairs) // 暴走せず上限で止まる
    expect(messages(send).some((m) => m.includes('自動修復'))).toBe(true)
  })

  it('音が戻ったら回復を通知する(古い警告を画面に残さない)', () => {
    const { pipeline, send } = makePipeline()
    pushSilentWindows(pipeline, 1)
    pipeline.pushAudio(voiced())
    expect(messages(send).some((m) => m.includes('会議音声が回復しました'))).toBe(true)
  })

  it('回復後に再発した無音は改めて警告する(一度発火して終わりにしない)', () => {
    const { pipeline, send } = makePipeline()
    pushSilentWindows(pipeline, 1)
    pipeline.pushAudio(voiced())
    pushSilentWindows(pipeline, 1)
    const warned = messages(send).filter((m) => m.includes('会議音声が届いていません'))
    expect(warned).toHaveLength(2)
  })
})
