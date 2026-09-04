import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const minutesMock = vi.hoisted(() => ({
  instances: [] as Array<{ llm: unknown; previous: string | null; updates: unknown[][] }>
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    readonly llm: unknown
    previous: string | null = null
    updates: unknown[][] = []

    constructor(llm: unknown) {
      this.llm = llm
      minutesMock.instances.push(this)
    }

    async update(...args: unknown[]): Promise<object> {
      this.updates.push(args)
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }

    replaceLlm(_llm: unknown): void {}
  }
}))

import { getLlm, resetLlmMock } from './helpers/llmMock'
import { resetListenSttMock } from './helpers/listenSttMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  minutesMock.instances.length = 0
  resetListenSttMock()
  resetLlmMock()
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('S30-13/S13-1: 議事録LLMのレーン固定とスレッド初期化', () => {
  it('refresh後に会話状態をresetしてもLiveMinutesはminutesレーンのLLMを使う', async () => {
    const subtitleLlm = { lane: 'subtitle' }
    const minutesLlm = { lane: 'live-minutes' }
    getLlm.mockImplementation(async (lane) =>
      lane === 'live-minutes' ? minutesLlm : subtitleLlm
    )

    const pipeline = new ListenPipeline(() => null)
    await flush()
    expect(minutesMock.instances).toHaveLength(1)
    expect(minutesMock.instances[0].llm).toBe(minutesLlm)

    pipeline.resetThread('next-thread')

    expect(minutesMock.instances).toHaveLength(2)
    expect(minutesMock.instances[1].llm).toBe(minutesLlm)
  })

  it('minutes LLMのrefreshが未完了でもresetは例外なく生成器を作らない', async () => {
    const oldMinutesLlm = { lane: 'old-live-minutes' }
    const subtitleLlm = { lane: 'subtitle' }
    getLlm.mockImplementation(async (lane) =>
      lane === 'live-minutes' ? oldMinutesLlm : subtitleLlm
    )
    const pipeline = new ListenPipeline(() => null)
    await flush()
    expect(minutesMock.instances).toHaveLength(1)

    let resolveMinutes!: (value: null) => void
    const pendingMinutes = new Promise<null>((resolve) => {
      resolveMinutes = resolve
    })
    getLlm.mockImplementation((lane) =>
      lane === 'live-minutes' ? pendingMinutes : Promise.resolve(subtitleLlm)
    )
    const refresh = pipeline.refreshProviders()
    await flush()
    expect(getLlm).toHaveBeenCalledWith('live-minutes', true)

    expect(() => pipeline.resetThread('while-refreshing')).not.toThrow()
    expect(minutesMock.instances).toHaveLength(1)

    resolveMinutes(null)
    await refresh
  })

  it('スレッド初期化は生成器を作り直してprevious相当の内部状態を破棄する', async () => {
    const minutesLlm = { lane: 'live-minutes' }
    getLlm.mockImplementation(async (lane) =>
      lane === 'live-minutes' ? minutesLlm : { lane: 'subtitle' }
    )
    const pipeline = new ListenPipeline(() => null)
    await flush()
    minutesMock.instances[0].previous = 'previous meeting state'

    pipeline.resetThread('fresh-thread')

    expect(minutesMock.instances).toHaveLength(2)
    expect(minutesMock.instances[1]).not.toBe(minutesMock.instances[0])
    expect(minutesMock.instances[1].previous).toBeNull()
  })

  it('粒度変更は即時投影だけ、同じ粒度の全体更新は根拠台帳を再構築する', async () => {
    vi.useFakeTimers()
    try {
      const minutesLlm = { lane: 'live-minutes' }
      getLlm.mockImplementation(async (lane) =>
        lane === 'live-minutes' ? minutesLlm : { lane: 'subtitle' }
      )
      const pipeline = new ListenPipeline(() => null)
      await flush()

      expect(pipeline.refreshLiveMinutesNow('detailed')).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(minutesMock.instances[0].updates.at(-1)?.[2]).toEqual({ rebuild: false })

      expect(pipeline.refreshLiveMinutesNow('detailed')).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(minutesMock.instances[0].updates.at(-1)?.[2]).toEqual({ rebuild: true })
    } finally {
      vi.useRealTimers()
    }
  })
})
