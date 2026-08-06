import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/inkdown', () => ({
  inkdownStatus: () => ({ available: false, vaultPath: null }),
  saveMinutesToFolder: vi.fn(),
  saveMinutesToInkdown: vi.fn()
}))

import {
  listenSessions,
  resetListenSttMock,
  setListenSttStartError
} from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { ListenPipeline } from '../src/main/listen'

const frame = (): ArrayBuffer => new ArrayBuffer(1600)

function statusMessages(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.STATUS)
    .map(([, status]) => (status as { message?: string }).message)
    .filter((m): m is string => typeof m === 'string')
}

async function startedPipeline(): Promise<{ pipeline: ListenPipeline; send: ReturnType<typeof vi.fn> }> {
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  const pipeline = new ListenPipeline(() => win)
  await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
  expect(listenSessions).toHaveLength(2) // [0]=相手ch, [1]=meチャンネル
  return { pipeline, send }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetListenSttMock()
  resetLlmMock(null)
  resetSettingsMock()
})

afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('R10/S7-4: Speakフェーズ連動の取込ゲート', () => {
  it('正当な長時間録音(31秒)ではme取込を誤って強制復帰しない', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('recording')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).not.toHaveBeenCalled()
    expect(statusMessages(send).some((m) => m.includes('自動復帰'))).toBe(false)
  })

  it('speaking固着は30秒で強制復帰する(フェーズウォッチドッグの保険)', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushAudio(frame())

    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(1)
    expect(statusMessages(send).some((m) => m.includes('自動復帰'))).toBe(true)
  })

  it('強制復帰後も新しいフェーズ遷移でゲートが再び働く(TTSエコー回り込み防止)', async () => {
    const { pipeline } = await startedPipeline()

    // speaking固着 → 強制復帰
    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushAudio(frame())
    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(1)

    // 固着フェーズと同じ'speaking'の再通知は無視するが、新しい遷移は受理する
    pipeline.setSpeakPhase('recording')
    pipeline.setSpeakPhase('speaking') // 新しいTTS発話(本物)
    pipeline.pushAudio(frame())

    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(1) // 取り込まれない
  })

  it('停止→再開で前セッションの停止タイムスタンプを引きずらない', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(29_000)
    await pipeline.stop()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await vi.advanceTimersByTimeAsync(2_000)

    send.mockClear()
    pipeline.pushAudio(frame())
    expect(statusMessages(send).some((m) => m.includes('自動復帰'))).toBe(false)
  })
})

describe('S1-5/R10: STT自動復帰リトライの枯渇通知', () => {
  it('60秒間に3回失敗したら以後のリトライ停止をユーザーへ一度だけ通知する', async () => {
    const { pipeline, send } = await startedPipeline()
    void pipeline // セッション取得のみ

    setListenSttStartError(new Error('boom'))
    listenSessions[0].fail(new Error('died')) // 相手chが死ぬ → ヘルスチェックが再起動を試みる

    await vi.advanceTimersByTimeAsync(10_000) // 1回目
    await vi.advanceTimersByTimeAsync(10_000) // 2回目
    await vi.advanceTimersByTimeAsync(10_000) // 3回目
    expect(statusMessages(send).filter((m) => m.includes('STT再起動失敗'))).toHaveLength(3)

    await vi.advanceTimersByTimeAsync(10_000) // 枠切れ → 通知
    const exhausted = statusMessages(send).filter((m) => m.includes('自動復帰を一時停止'))
    expect(exhausted).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(10_000) // 通知は繰り返さない
    expect(statusMessages(send).filter((m) => m.includes('自動復帰を一時停止'))).toHaveLength(1)
  })
})
