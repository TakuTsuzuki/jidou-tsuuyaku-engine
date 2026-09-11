import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { ListenPipeline } from '../src/main/listen'
import { IPC } from '@shared/ipc'

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
import { shouldGenerateLiveMinutes } from '@shared/liveMinutesSchedule'
import { config } from '../src/main/config'

/**
 * S30-13: 議事録の生成ペース。**この機構にテストが無かった**(T76 観点E)。
 * 壊れると「会議中ずっとオンデバイスLLMが走って端末が重い」実地報告(2026-08-11)へ逆戻りするが、
 * 症状は重さとしてしか出ないためE2Eでも自動では気づけない。
 */
const pacing = { startDelayMs: 5 * 60_000, intervalMs: 5 * 60_000 }
const t = (sinceStartMs: number, sinceLastMs: number, force = false): boolean =>
  shouldGenerateLiveMinutes({ sinceStartMs, sinceLastMs, force }, pacing)

describe('S30-13 リアルタイム議事録の生成ペース', () => {
  it('開始直後は生成しない(序盤は材料が乏しく幻覚も出やすい)', () => {
    expect(t(0, Number.MAX_SAFE_INTEGER)).toBe(false)
    expect(t(60_000, Number.MAX_SAFE_INTEGER)).toBe(false)
    // 猶予ちょうどでは、間隔条件を満たしていれば生成する
    expect(t(pacing.startDelayMs, Number.MAX_SAFE_INTEGER)).toBe(true)
  })

  it('猶予後も最短間隔を守る(発言のたびに走らせない)', () => {
    const afterDelay = pacing.startDelayMs + 1
    expect(t(afterDelay, 0)).toBe(false)
    expect(t(afterDelay, pacing.intervalMs - 1)).toBe(false)
    expect(t(afterDelay, pacing.intervalMs)).toBe(true)
  })

  it('forceは猶予も間隔も無視する(書き出し前の最終更新・UIの今すぐ更新)', () => {
    expect(t(0, 0, true)).toBe(true)
    expect(t(1_000, 1_000, true)).toBe(true)
  })

  it('実際のconfigが「会議中ずっと走る」設定になっていない(退行の防止)', () => {
    // 4秒デバウンスで毎回走らせていた旧実装へ戻す変更を検出する
    expect(config.liveMinutes.startDelayMs).toBeGreaterThanOrEqual(60_000)
    expect(config.liveMinutes.intervalMs).toBeGreaterThanOrEqual(60_000)
    // configの実値でも判定が成立すること(型と単位の取り違え防止)
    expect(
      shouldGenerateLiveMinutes(
        { sinceStartMs: 0, sinceLastMs: 0, force: false },
        config.liveMinutes
      )
    ).toBe(false)
  })
})


describe('S49 automatic update liveness', () => {
  it('確定発話が1秒ごとに来ても最初の予約から4秒で表示更新する', async () => {
    vi.useFakeTimers()
    const update = vi.fn().mockResolvedValue({ currentIssue: '会話全体', overview: '', points: [], decisions: [], actionItems: [], openQuestions: [] })
    const send = vi.fn()
    // Exercise the real scheduler without launching capture or providers.
    const pipeline = Object.assign(Object.create(ListenPipeline.prototype), {
      store: new ContextStore(),
      liveMinutes: { update }, listenStartedAtMs: Date.now() - config.liveMinutes.startDelayMs,
      lastLiveMinutesAtMs: 0, threadGeneration: 1, minutesDetail: 'standard', langs: { myLang: 'ja' },
      liveTimer: null, liveBusy: false, pendingLiveMinutesRefresh: 'none',
      win: () => ({ isDestroyed: () => false, webContents: { send, isDestroyed: () => false } })
    })
    pipeline.scheduleLiveMinutes()
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(1_000)
      pipeline.scheduleLiveMinutes()
    }
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(update).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(IPC.M2R.LIVE_MINUTES, expect.objectContaining({ currentIssue: '会話全体' }))
    expect(pipeline.liveTimer).toBeNull()
  })
})

describe('S49 output-language revision', () => {
  it('言語変更前に開始した議事録を表示せず、新言語で追走する', async () => {
    vi.useFakeTimers()
    let finish!: (value: any) => void
    const result = (text: string) => ({ currentIssue:text, overview:'', points:[], decisions:[], actionItems:[], openQuestions:[] })
    const update = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue(result('English result'))
    const send = vi.fn()
    const pipeline = Object.assign(Object.create(ListenPipeline.prototype), {
      store: new ContextStore(),
      liveMinutes:{update}, threadGeneration:1, languageRevision:0, minutesDetail:'standard', langs:{myLang:'ja',meetingLang:'en'},
      status:{listening:false}, translationLanes:{}, pendingTranslate:new Map(), backfillTranslations:vi.fn(),
      liveTimer:null, liveBusy:false, pendingLiveMinutesRefresh:'none',
      win:() => ({isDestroyed:()=>false,webContents:{send,isDestroyed:()=>false}})
    })
    pipeline.scheduleLiveMinutes({immediate:true})
    await vi.advanceTimersByTimeAsync(0)
    await pipeline.setLangsLive({myLang:'en',meetingLang:'ja'})
    await vi.advanceTimersByTimeAsync(0)
    finish(result('旧言語の結果'))
    await vi.advanceTimersByTimeAsync(1)
    expect(send).not.toHaveBeenCalledWith(IPC.M2R.LIVE_MINUTES, expect.objectContaining({currentIssue:'旧言語の結果'}))
    expect(send).toHaveBeenCalledWith(IPC.M2R.LIVE_MINUTES, expect.objectContaining({currentIssue:'English result'}))
  })
})
