import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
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

describe('S4-2(v3)/R21: 相手チャンネルは常時取込', () => {
  it('speakingフェーズ中も相手ch音声はSTTへ流れ続ける(旧「TTS発話中は破棄」の撤廃)', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    pipeline.pushAudio(frame())
    pipeline.pushAudio(frame())

    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(2)
    expect(statusMessages(send).some((m) => m.includes('自動復帰'))).toBe(false)
  })

  it('recording/translating/live中も相手chは流れ続ける', async () => {
    const { pipeline } = await startedPipeline()
    for (const phase of ['recording', 'translating', 'live', 'idle'] as const) {
      pipeline.setSpeakPhase(phase)
      pipeline.pushAudio(frame())
    }
    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(4)
  })
})

describe('S7-8: フェーズ別の取込停止クロックと強制復帰', () => {
  it('recording 35秒後のtranslating遷移直後は強制復帰しない', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('recording')
    await vi.advanceTimersByTimeAsync(35_000)
    pipeline.setSpeakPhase('translating')
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).not.toHaveBeenCalled()
    expect(statusMessages(send).some((m) => m.includes('自動復帰しました(取込停止'))).toBe(false)
  })

  it('S7-8: 強制復帰時にSpeak復旧コールバックを呼ぶ', async () => {
    const onForceResume = vi.fn()
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(
      () => win,
      undefined,
      undefined,
      undefined,
      undefined,
      onForceResume
    )
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())

    expect(onForceResume).toHaveBeenCalledTimes(1)
  })
})

describe('R10/S7-4: 自分ch(マイク)のフェーズ連動ゲート', () => {
  it('正当な長時間録音(31秒)ではme取込を誤って強制復帰しない', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('recording')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).not.toHaveBeenCalled()
    expect(statusMessages(send).some((m) => m.includes('自動復帰しました(取込停止'))).toBe(false)
  })

  it('speaking固着は30秒で強制復帰しmeが再び流れる(フェーズウォッチドッグの保険)', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(1)
    expect(statusMessages(send).some((m) => m.includes('自動復帰しました(取込停止'))).toBe(true)
  })

  it('強制復帰後も新しいフェーズ遷移でゲートが再び働く', async () => {
    const { pipeline } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())
    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(1)

    // 固着フェーズと同じ'speaking'の再通知は無視するが、新しい遷移は受理する
    pipeline.setSpeakPhase('recording')
    pipeline.setSpeakPhase('speaking') // 新しいTTS発話(本物)
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(1) // 取り込まれない
  })

  it('停止→再開で前セッションの停止タイムスタンプを引きずらない', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(29_000)
    await pipeline.stop()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await vi.advanceTimersByTimeAsync(2_000)

    send.mockClear()
    pipeline.pushMyAudio(frame())
    expect(statusMessages(send).some((m) => m.includes('自動復帰しました(取込停止'))).toBe(false)
  })
})

describe('S1-12/LF-14: STT自動復帰(有界バックオフ+ジャーナル追い付き)', () => {
  it('1/2/4/8/16秒の5回で打ち切り、手動再試行案内を1回だけ維持する', async () => {
    const { pipeline, send } = await startedPipeline()
    void pipeline

    setListenSttStartError(new Error('boom'))
    listenSessions[0].fail(new Error('died')) // 相手chが死ぬ → ヘルスチェックが再起動を試みる

    await vi.advanceTimersByTimeAsync(120_000)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })
    const manualRetry = statusMessages(send).filter((m) => m.includes('手動で再試行'))
    expect(manualRetry).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })
    expect(statusMessages(send).filter((m) => m.includes('手動で再試行'))).toHaveLength(1)
  })

  it('セッション死亡中の相手ch音声はジャーナルに溜まり、復帰後に追い付いて投入される', async () => {
    const { pipeline, send } = await startedPipeline()

    setListenSttStartError(new Error('boom'))
    listenSessions[0].fail(new Error('died'))

    // 死亡中に5フレーム到着(旧実装は無警告全損)
    for (let i = 0; i < 5; i++) pipeline.pushAudio(frame())

    setListenSttStartError(null) // サーバー復活
    await vi.advanceTimersByTimeAsync(10_000)

    const revived = listenSessions.at(-1)!
    expect(revived).not.toBe(listenSessions[0])
    expect(revived.sendAudio.mock.calls.length).toBeGreaterThanOrEqual(5)
    expect(statusMessages(send).some((m) => m.includes('取りこぼしました'))).toBe(false)
  })
})
