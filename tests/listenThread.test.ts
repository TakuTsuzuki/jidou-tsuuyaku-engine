import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { TranscriptSegment } from '@shared/types'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/helperProcesses', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/helperProcesses')>(),
  getMtLane: () => new LlmTranslator(null)
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    replaceLlm(): void {}

    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import { listenSessions, resetListenSttMock, setListenSttName } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import {
  LlmTranslator,
  resetTranslatorMock,
  setTranslatorError,
  setTranslatorStreamFactory,
  translateCalls
} from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

function sentSegments(send: ReturnType<typeof vi.fn>): TranscriptSegment[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.TRANSCRIPT)
    .map(([, seg]) => seg as TranscriptSegment)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function acousticFrame(index: number, scale = 1): ArrayBuffer {
  const samples = new Int16Array(800)
  for (let i = 0; i < samples.length; i++) {
    const absolute = index * samples.length + i
    samples[i] = Math.round(
      scale * (7_000 * Math.sin(absolute * 0.071) + 2_500 * Math.sin(absolute * 0.017 + 0.4))
    )
  }
  return samples.buffer
}

function independentAcousticFrame(index: number): ArrayBuffer {
  const samples = new Int16Array(800)
  for (let i = 0; i < samples.length; i++) {
    const absolute = index * samples.length + i
    samples[i] = Math.round(
      6_000 * Math.sin(absolute * 0.043 + 1.2) + 2_500 * Math.sin(absolute * 0.013)
    )
  }
  return samples.buffer
}

function pushCapturedMyAudio(pipeline: ListenPipeline, frame: ArrayBuffer): void {
  pipeline.pushMyRawAudio(frame)
  pipeline.pushMyAudio(frame)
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

describe('S11-2: 言語ライブ切替時の訳バックフィル', () => {
  it('不足言語の訳だけを追加生成し、既存訳を破壊しない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush() // refreshProviders完了待ち
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    // 相手(en)の確定 → ja訳が生成される
    listenSessions[0].emit({ utteranceId: 'u1', text: 'hello', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    await flush()
    expect(translateCalls).toEqual([{ text: 'hello', targetLang: 'ja' }])

    // 自分の言語をzhへ切替 → zh訳だけが追加生成される(jaは再生成しない)
    resetTranslatorMock()
    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    expect(translateCalls).toEqual([{ text: 'hello', targetLang: 'zh' }])

    // ContextStoreの最終形は ja/zh 両方の訳を保持している(非破壊マージ)
    const finals = pipeline.getStore().finalSegments()
    expect(finals).toHaveLength(1)
    expect(finals[0].translations).toEqual({ ja: 'ja訳:hello', zh: 'zh訳:hello' })
  })

  it('既存字幕は最新発話から再翻訳し、新着発話を過去backfillより先に処理する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({ utteranceId: 'old', text: 'oldest', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    listenSessions[0].emit({ utteranceId: 'middle', text: 'middle', isFinal: true, lang: 'en', startMs: 5_000, endMs: 5_900 })
    listenSessions[0].emit({ utteranceId: 'new', text: 'newest', isFinal: true, lang: 'en', startMs: 10_000, endMs: 10_900 })
    await flush()

    resetTranslatorMock()
    let releaseNewest: (() => void) | undefined
    const newestGate = new Promise<void>((resolve) => { releaseNewest = resolve })
    setTranslatorStreamFactory((request) => (async function *translate(): AsyncGenerator<string> {
      if (request.text === 'newest') await newestGate
      yield `${request.targetLang}訳:${request.text}`
    })())

    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'zh' })
    await vi.waitFor(() => expect(translateCalls).toHaveLength(1))
    expect(translateCalls[0]).toEqual({ text: 'newest', targetLang: 'zh' })

    const latestRemote = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)
    latestRemote?.emit({ utteranceId: 'live', text: 'live arrival', isFinal: true, lang: 'en',
      startMs: 15_000, endMs: 15_900 })
    await flush()
    expect(translateCalls).toHaveLength(1)

    releaseNewest?.()
    await vi.waitFor(() => expect(translateCalls.map((call) => call.text)).toEqual([
      'newest', 'live arrival', 'middle', 'oldest'
    ]))
  })

  it('連続言語変更で旧revisionの翻訳を送信と保存のどちらにも混ぜない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    listenSessions[0].emit({ utteranceId: 'revision', text: 'revision fence', isFinal: true,
      lang: 'en', startMs: 0, endMs: 900 })
    await flush()

    resetTranslatorMock()
    let releaseZh: (() => void) | undefined
    const zhGate = new Promise<void>((resolve) => { releaseZh = resolve })
    setTranslatorStreamFactory((request) => (async function *translate(): AsyncGenerator<string> {
      if (request.targetLang === 'zh') await zhGate
      yield `${request.targetLang}訳:${request.text}`
    })())

    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'zh' })
    await vi.waitFor(() => expect(translateCalls).toContainEqual({ text: 'revision fence', targetLang: 'zh' }))
    const eventBoundary = send.mock.calls.length
    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'ko' })
    releaseZh?.()
    await vi.waitFor(() => expect(translateCalls).toContainEqual({ text: 'revision fence', targetLang: 'ko' }))
    await flush()

    const lateTranslations = send.mock.calls.slice(eventBoundary)
      .filter(([channel]) => channel === IPC.M2R.TRANSLATION)
      .map(([, payload]) => payload as { lang: string })
    expect(lateTranslations.some((payload) => payload.lang === 'zh')).toBe(false)
    expect(pipeline.getStore().finalSegments()[0].translations).toEqual({
      ja: 'ja訳:revision fence', ko: 'ko訳:revision fence'
    })
  })

  it('会議を跨いで同じIDと原文が再利用されても旧generationの訳を送信・保存しない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()

    let releaseOld: (() => void) | undefined
    const oldGate = new Promise<void>((resolve) => { releaseOld = resolve })
    let invocation = 0
    setTranslatorStreamFactory(() => {
      const current = ++invocation
      return (async function *translate(): AsyncGenerator<string> {
        if (current === 1) await oldGate
        yield current === 1 ? '旧会議の訳' : '新会議の訳'
      })()
    })

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    listenSessions[0].emit({ utteranceId: 'aba-id', text: 'identical source', isFinal: true,
      lang: 'en', startMs: 0, endMs: 900 })
    await vi.waitFor(() => expect(translateCalls).toHaveLength(1))

    await pipeline.resetThread('meeting-generation-2')
    const secondMeetingBoundary = send.mock.calls.length
    listenSessions[0].emit({ utteranceId: 'aba-id', text: 'identical source', isFinal: true,
      lang: 'en', startMs: 1_000, endMs: 1_900 })
    await vi.waitFor(() => expect(translateCalls).toHaveLength(2))
    await vi.waitFor(() => expect(pipeline.getStore().finalSegments()[0]?.translations?.ja)
      .toBe('新会議の訳'))

    releaseOld?.()
    await flush()

    const secondMeetingTranslations = send.mock.calls.slice(secondMeetingBoundary)
      .filter(([channel]) => channel === IPC.M2R.TRANSLATION)
      .map(([, payload]) => (payload as { text?: string }).text)
    expect(secondMeetingTranslations).not.toContain('旧会議の訳')
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ text: 'identical source', translations: { ja: '新会議の訳' } })
    ])
  })
})

describe('P20/A-06: provider terminal final composition', () => {
  it.each(['metadata', 'diagnostic-metadata', 'close'])('S60-7 keeps %s save failure after stopping and retrying', async (failure) => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    pipeline.setSessionStamp('')
    const internals = pipeline as unknown as {
      meetingLog: { logMeta(value: unknown): void; flush(): Promise<void>; close(): Promise<void> }
      remoteGeneration: number
      myGeneration: number
    }
    const generations = [internals.remoteGeneration, internals.myGeneration]
    // S72-2: 停止はジャーナルをflushするだけ(closeは新しいノート/終了)
    const log = { logMeta: vi.fn(), flush: vi.fn(async () => {}), close: vi.fn(async () => {}) }
    internals.meetingLog = log
    if (failure === 'close') log.flush.mockRejectedValueOnce(new Error('synthetic log close failure'))
    else log.logMeta.mockImplementationOnce(() => { throw new Error('synthetic log metadata failure') })
    if (failure === 'diagnostic-metadata') {
      listenSessions[0].flush.mockRejectedValueOnce(new Error('synthetic provider flush failure'))
    }

    let thrown: unknown
    try { await pipeline.stop() } catch (error) { thrown = error }
    expect(listenSessions[0].close).toHaveBeenCalledOnce()
    expect(listenSessions[1].close).toHaveBeenCalledOnce()
    expect(log.flush).toHaveBeenCalledOnce()
    expect(log.close).not.toHaveBeenCalled()
    expect([internals.remoteGeneration, internals.myGeneration]).toEqual(generations.map((n) => n + 1))
    const stopped = pipeline.getStatus()
    expect(stopped.listening).toBe(false)
    expect(stopped.lastMeetingOutcome).toMatchObject({
      kind: 'failed', issues: expect.arrayContaining([expect.objectContaining({ stage: 'artifact', kind: 'error' })])
    })
    if (failure === 'diagnostic-metadata') {
      expect(stopped.lastMeetingOutcome?.issues).toContainEqual(expect.objectContaining({ stage: 'remote-flush' }))
    }
    expect(thrown).toBeUndefined()
    expect((await pipeline.stop()).lastMeetingOutcome).toEqual(stopped.lastMeetingOutcome)
    expect(log.flush).toHaveBeenCalledOnce()
    expect((await pipeline.start({ meetingLang: 'en', myLang: 'zh' })).listening).toBe(true)
  })

  it.each([0, 1])('S60-7 retries failed close on lane %i without erasing earlier artifact failures', async (failedLane) => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    pipeline.setSessionStamp('')
    setTranslatorError(new Error('terminal translation unavailable'))
    listenSessions[0].emit({
      utteranceId: 'terminal-error', text: '終了前の発言', isFinal: true,
      lang: 'zh', startMs: 0, endMs: 500
    })
    await flush()
    listenSessions[0].flush.mockRejectedValueOnce(new Error('terminal flush failed'))
    listenSessions[failedLane].close.mockRejectedValueOnce(new Error('provider close failed'))

    const stopped = await pipeline.stop()
    const earlierIssues = stopped.lastMeetingOutcome!.issues.filter((issue) => !issue.stage.endsWith('-close'))
    expect(earlierIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'remote-flush', kind: 'error' }),
      expect.objectContaining({ stage: 'translation', kind: 'error' })
    ]))
    expect(stopped.lastMeetingOutcome?.issues).toContainEqual(expect.objectContaining({
      stage: failedLane === 0 ? 'remote-close' : 'my-close', kind: 'error'
    }))

    const retried = await pipeline.stop()
    expect(listenSessions[failedLane].close).toHaveBeenCalledTimes(2)
    expect(listenSessions[1 - failedLane].close).toHaveBeenCalledOnce()
    expect(listenSessions[0].flush).toHaveBeenCalledOnce()
    expect(listenSessions[1].flush).toHaveBeenCalledOnce()
    expect(retried.listening).toBe(false)
    expect(retried.lastMeetingOutcome).toEqual({ kind: 'failed', issues: earlierIssues })
    expect((await pipeline.stop()).lastMeetingOutcome).toEqual(retried.lastMeetingOutcome)
  })

  it('S60-7 waits for the same timed-out close, blocking new meetings until retry confirms completion', async () => {
    vi.useFakeTimers()
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    let finishClose!: () => void
    const closeGate = new Promise<void>((resolve) => { finishClose = resolve })
    listenSessions[0].close.mockImplementationOnce(() => closeGate)
    listenSessions[1].close.mockImplementationOnce(() => closeGate)
    const stopping = pipeline.stop()
    await vi.advanceTimersByTimeAsync(2_100)
    expect((await stopping).lastMeetingOutcome).toMatchObject({
      kind: 'incomplete', issues: [
        { stage: 'remote-close', kind: 'timeout' }, { stage: 'my-close', kind: 'timeout' }
      ]
    })
    await expect(pipeline.start({ meetingLang: 'en', myLang: 'zh' })).rejects.toThrow('meeting-cleanup-pending')
    await expect(pipeline.resetThread('meeting-20260910-120000')).rejects.toThrow('meeting-cleanup-pending')
    expect(listenSessions).toHaveLength(2)

    let finished = false
    const retry = pipeline.stop().then((status) => { finished = true; return status })
    const duplicate = pipeline.stop()
    await vi.advanceTimersByTimeAsync(100)
    expect(finished).toBe(false)
    expect(listenSessions[0].close).toHaveBeenCalledOnce()
    expect(listenSessions[1].close).toHaveBeenCalledOnce()
    expect(pipeline.getStatus().listening).toBe(false)

    finishClose()
    const status = await retry
    expect(await duplicate).toEqual(status)
    expect(status.lastMeetingOutcome).toEqual({ kind: 'complete', issues: [] })
    expect(listenSessions[0].flush).toHaveBeenCalledOnce()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    expect(listenSessions).toHaveLength(4)
    await pipeline.stop()
    expect(listenSessions[0].close).toHaveBeenCalledOnce()
    expect(listenSessions[1].close).toHaveBeenCalledOnce()
    expect(listenSessions[2].close).toHaveBeenCalledOnce()
    expect(listenSessions[3].close).toHaveBeenCalledOnce()
  })

  it('S60-7 retries a timed-out close only after that attempt rejects', async () => {
    vi.useFakeTimers()
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    let rejectClose!: (error: Error) => void
    listenSessions[0].close.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectClose = reject }))
    const stopping = pipeline.stop()
    await vi.advanceTimersByTimeAsync(2_100)
    await stopping
    rejectClose(new Error('late close failure'))
    await flush()
    expect((await pipeline.stop()).lastMeetingOutcome).toEqual({ kind: 'complete', issues: [] })
    expect(listenSessions[0].close).toHaveBeenCalledTimes(2)
    expect(listenSessions[1].close).toHaveBeenCalledOnce()
  })

  it.each([1, 2])('S60-7 assembler flush %i failure still stops input, closes providers and finalizes the log', async (failedFlush) => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    pipeline.setSessionStamp('')
    const internals = pipeline as unknown as {
      remoteAssembler: { flush(): void }
      meetingLog: { logMeta(value: unknown): void; flush(): Promise<void>; close(): Promise<void> }
    }
    const log = { logMeta: vi.fn(), flush: vi.fn(async () => {}), close: vi.fn(async () => {}) }
    internals.meetingLog = log
    const inputChanged = vi.fn()
    pipeline.onListeningChange = inputChanged
    let flushCount = 0
    const assembler = vi.spyOn(internals.remoteAssembler, 'flush').mockImplementation(() => {
      if (++flushCount === failedFlush) throw new Error('synthetic assembler final failure')
    })
    let thrown: unknown
    try { await pipeline.stop() } catch (error) { thrown = error }
    try {
      expect(pipeline.getStatus().listening).toBe(false)
      expect(inputChanged).toHaveBeenCalledExactlyOnceWith(false)
      expect(listenSessions[0].flush).toHaveBeenCalledOnce()
      expect(listenSessions[1].flush).toHaveBeenCalledOnce()
      expect(listenSessions[0].close).toHaveBeenCalledOnce()
      expect(listenSessions[1].close).toHaveBeenCalledOnce()
      expect(log.flush).toHaveBeenCalledOnce() // S72-2: 停止はflush、closeは新しいノート/終了
      const outcome = pipeline.getStatus().lastMeetingOutcome
      expect(outcome).toMatchObject({ kind: 'failed', issues: [
        { stage: 'remote-flush', kind: 'error', reason: 'synthetic assembler final failure' }
      ] })
      expect(log.logMeta).toHaveBeenCalledWith({ meetingFinalization: outcome })
      expect(thrown).toBeUndefined()
    } finally { assembler.mockRestore() }
  })

  it('S64: StopはAEC待機中の末尾PCMを受理してからproviderをflushし、会議外PCMを受理しない', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    pipeline.setSessionStamp('')
    const pending = [acousticFrame(0), acousticFrame(1)]
    const order: string[] = []
    pipeline.onListeningChange = (listening) => {
      if (listening) return
      order.push('capture-stopped')
      // MicSession.stopFeed synchronously publishes device status, re-entering sendStatus.
      pipeline.setActiveMic(null)
      for (const frame of pending) pipeline.pushMyAudio(frame)
      order.push('aec-drained')
    }
    listenSessions[1].flush.mockImplementationOnce(() => {
      order.push('provider-flush')
      listenSessions[1].emit({ utteranceId: 'stop-tail', text: '请保留停止前的音频。',
        isFinal: true, lang: 'zh', startMs: 0, endMs: 100 })
    })
    const stopped = await pipeline.stop()
    expect(listenSessions[1].sendAudio.mock.calls.map(([pcm]) => pcm)).toEqual(pending.map(frame => Buffer.from(frame)))
    expect(order).toEqual(['capture-stopped', 'aec-drained', 'provider-flush'])
    expect(stopped.listening).toBe(false)
    expect(stopped.lastMeetingOutcome?.kind).toBe('complete')
    expect(pipeline.getStore().finalSegments().some(segment => segment.text === '请保留停止前的音频。')).toBe(true)
    pipeline.pushMyAudio(acousticFrame(2))
    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(2)
    expect(pipeline.listenFlow().me).toMatchObject({ ingestFrames: 2, sttConsumed: 2, journalDropped: 0 })
  })

  it('S64: 停止hookから再入したStopも同じ終端を待ち、即時Startを拒否する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'zh' })
    await flush()
    pipeline.setSessionStamp('')
    let finish!: () => void
    listenSessions[1].close.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    let nested: Promise<unknown> | undefined, nestedFinished = false
    const changed = vi.fn((listening: boolean) => {
      if (listening) return
      nested = pipeline.stop().then(() => { nestedFinished = true })
    })
    pipeline.onListeningChange = changed
    const stopping = pipeline.stop()
    await expect(pipeline.start({ meetingLang: 'en', myLang: 'zh' })).rejects.toThrow('meeting-cleanup-pending')
    await flush()
    const resolvedBeforeClose = nestedFinished
    finish()
    await stopping
    await nested
    expect(resolvedBeforeClose).toBe(false)
    expect(changed).toHaveBeenCalledExactlyOnceWith(false)
    expect(listenSessions).toHaveLength(2)
    for (const session of listenSessions) {
      expect(session.flush).toHaveBeenCalledOnce()
      expect(session.close).toHaveBeenCalledOnce()
    }
  })

  it('stopはflushで遅延到着したfinalの翻訳確定を待ってから戻る', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    // This composition test owns provider finalization, not filesystem export.
    pipeline.setSessionStamp('')

    listenSessions[0].flush.mockImplementationOnce(() => new Promise<void>((resolve) => {
      setTimeout(() => {
        listenSessions[0].emit({
          utteranceId: 'terminal-final',
          text: 'provider terminal final',
          isFinal: true,
          lang: 'en',
          startMs: 0,
          endMs: 900
        })
        resolve()
      }, 20)
    }))

    await pipeline.stop()

    expect(listenSessions[0].flush).toHaveBeenCalledOnce()
    expect(listenSessions[0].close).toHaveBeenCalledOnce()
    expect(translateCalls).toContainEqual({ text: 'provider terminal final', targetLang: 'ja' })
    expect(pipeline.getStore().finalSegments()).toContainEqual(
      expect.objectContaining({ text: 'provider terminal final', translations: { ja: 'ja訳:provider terminal final' } })
    )
  })

  it('provider terminal timeout is canonical incomplete, never complete', async () => {
    vi.useFakeTimers()
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    listenSessions[0].flush.mockImplementationOnce(() => new Promise<void>(() => undefined))

    const stopping = pipeline.stop()
    await vi.advanceTimersByTimeAsync(2_100)
    const status = await stopping

    expect(status.lastMeetingOutcome).toMatchObject({
      kind: 'incomplete',
      issues: [expect.objectContaining({ stage: 'remote-flush', kind: 'timeout' })]
    })
  })

  it('provider and terminal translation errors produce canonical failed', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    pipeline.setSessionStamp('')
    setTranslatorError(new Error('terminal translator unavailable'))
    listenSessions[0].emit({
      utteranceId: 'terminal-translation-error', text: '終了前の発言', isFinal: true,
      lang: 'zh', startMs: 0, endMs: 500
    })
    await flush()
    listenSessions[0].flush.mockRejectedValueOnce(new Error('terminal provider error'))

    const status = await pipeline.stop()
    expect(status.lastMeetingOutcome?.kind).toBe('failed')
    expect(status.lastMeetingOutcome?.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'remote-flush', kind: 'error' }),
      expect.objectContaining({ stage: 'translation', kind: 'error' })
    ]))
  })
})

describe('P22: typed production outcomes', () => {
  it('Speak terminal outcomeをactual transcript/storeへ同一effect keyで永続化する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.addSpeakSegment('me-u1', '確認します', 'I will check', undefined, {
      effectKey: 'me-u1', kind: 'playback-completed', playbackGeneration: 3,
      playedFrames: 480, routeProof: 'diagnostics-unavailable'
    })
    expect(pipeline.getStore().finalSegments()).toContainEqual(expect.objectContaining({
      id: 'me-u1', speechOutcome: expect.objectContaining({
        effectKey: 'me-u1', kind: 'playback-completed', routeProof: 'diagnostics-unavailable'
      })
    }))
  })

  it('retryable translation dependency failureをtyped保存しprovider refreshで回復する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    setTranslatorError(new Error('adapter temporarily unavailable'))
    listenSessions[0].emit({
      utteranceId: 'retry-translation', text: 'retry me', isFinal: true,
      lang: 'en', startMs: 0, endMs: 500
    })
    await flush()
    expect(pipeline.getStore().finalSegments()[0].translationOutcomes?.ja).toMatchObject({
      kind: 'failed', retryable: true, reason: 'adapter-failed'
    })

    setTranslatorError(null)
    await pipeline.refreshProviders()
    await flush()
    expect(pipeline.getStore().finalSegments()[0].translationOutcomes?.ja).toMatchObject({
      kind: 'translated', provider: 'mock-translator'
    })
  })
})

describe('S11: 言語切替のセッション整合性', () => {
  it('direct cloud session ready後もprocessing commitまではPCMをjournalに保持する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    await pipeline.restartSttForProviderChange({ deferAudioUntilProcessingCommit: true })
    const remote = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    const mine = listenSessions.filter((session) => session.opts.channel === 'my').at(-1)!
    pipeline.pushAudio(acousticFrame(1))
    pushCapturedMyAudio(pipeline, acousticFrame(2))
    expect(remote.sendAudio).not.toHaveBeenCalled()
    expect(mine.sendAudio).not.toHaveBeenCalled()

    pipeline.releaseProviderEffectsAfterProcessingCommit()
    expect(remote.sendAudio).toHaveBeenCalledOnce()
    expect(mine.sendAudio).toHaveBeenCalledOnce()
  })

  it('selfの選択値を初回・ライブ切替・provider再接続のmeレーンSTTへ常に渡す', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    expect(listenSessions.find((session) => session.opts.channel === 'my')?.opts.language).toBe('ja')

    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'ko' })
    expect(listenSessions.filter((session) => session.opts.channel === 'my').at(-1)?.opts.language).toBe('ko')

    await pipeline.restartSttForProviderChange()
    expect(listenSessions.filter((session) => session.opts.channel === 'my').at(-1)?.opts.language).toBe('ko')
  })

  it('S62-5: 両レーンへ相手側の言語を並走言語として渡し、どちらの言語を切り替えても追従する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const latest = (channel: 'remote' | 'my') =>
      listenSessions.filter((session) => session.opts.channel === channel).at(-1)?.opts
    expect(latest('remote')).toMatchObject({ language: 'en', secondaryLanguage: 'ja', showSecondaryDrafts: true })
    expect(latest('my')).toMatchObject({ language: 'ja', secondaryLanguage: 'en' })
    // 自分レーンは相手の声の回り込みを速報に出さない(音響エコー判定は確定文だけに効く)
    expect(latest('my')?.showSecondaryDrafts).toBeUndefined()

    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'ko' })
    await flush()
    expect(latest('remote')).toMatchObject({ language: 'en', secondaryLanguage: 'ko' })
    expect(latest('my')).toMatchObject({ language: 'ko', secondaryLanguage: 'en' })

    await pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ko' })
    await flush()
    expect(latest('remote')).toMatchObject({ language: 'zh', secondaryLanguage: 'ko' })
    expect(latest('my')).toMatchObject({ language: 'ko', secondaryLanguage: 'zh' })
  })

  it('S1-13(v3): 未確定の行は、開始時刻が後から動いても初めて出た位置に留まる', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    const remote = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    const sent: Array<{ id: string; startMs: number; isFinal: boolean }> = []
    const original = (pipeline as unknown as { sendTranscript: (segment: { id: string; startMs: number; isFinal: boolean }) => boolean }).sendTranscript.bind(pipeline)
    ;(pipeline as unknown as { sendTranscript: (segment: { id: string; startMs: number; isFinal: boolean }) => boolean }).sendTranscript = (segment) => {
      sent.push({ id: segment.id, startMs: segment.startMs, isFinal: segment.isFinal })
      return original(segment)
    }
    remote.emit({ utteranceId: 'apple-2nd-0', text: 'はい', isFinal: false, lang: 'ja', startMs: 1000, endMs: 1500 })
    remote.emit({ utteranceId: 'apple-2nd-0', text: 'はい、そうですね', isFinal: false, lang: 'ja', startMs: 1800, endMs: 2500 })
    await flush()
    const drafts = sent.filter((entry) => entry.id.endsWith('apple-2nd-0') && !entry.isFinal)
    expect(drafts).toHaveLength(2)
    expect(drafts[1].startMs).toBe(drafts[0].startMs)
  })

  it('self STT障害の自動復帰でも現在のself選択を保つ', async () => {
    vi.useFakeTimers()
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'vi' })
    await flush()
    const initialMy = listenSessions.find((session) => session.opts.channel === 'my')
    initialMy?.fail(new Error('injected my STT failure'))
    await vi.advanceTimersByTimeAsync(2_100)
    expect(listenSessions.filter((session) => session.opts.channel === 'my').at(-1)?.opts.language).toBe('vi')
  })

  it('再接続後にprovider idが再利用されても別セグメントになり、旧イベントは無視する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'ja', myLang: 'en' })

    listenSessions[0].emit({
      utteranceId: 'u0',
      text: '切替前です。',
      isFinal: true,
      lang: 'ja',
      startMs: 0,
      endMs: 800
    })
    await pipeline.setLangsLive({ meetingLang: 'auto', myLang: 'en' })
    expect(listenSessions[2].opts.language).toBe('auto')
    listenSessions[2].emit({
      utteranceId: 'u0',
      text: 'After switching.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 800
    })
    listenSessions[0].emit({
      utteranceId: 'late-old',
      text: '旧セッションの遅延結果',
      isFinal: true,
      lang: 'ja',
      startMs: 900,
      endMs: 1_200
    })

    const finals = pipeline.getStore().finalSegments()
    expect(finals.map((segment) => segment.text)).toEqual(['切替前です。', 'After switching.'])
    expect(new Set(finals.map((segment) => segment.id)).size).toBe(2)
    expect(finals.some((segment) => segment.text.includes('旧セッション'))).toBe(false)
  })

  it('連続変更は最後の言語だけでセッションを開始する', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const first = pipeline.setLangsLive({ meetingLang: 'ja', myLang: 'en' })
    const second = pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'en' })
    await Promise.all([first, second])
    // S62-5以後は自分レーンも張り直すため、相手レーンだけを見る
    const remote = listenSessions.filter((session) => session.opts.channel === 'remote')
    expect(remote.at(-1)?.opts.language).toBe('zh')
    expect(remote).toHaveLength(2)
  })

  it('autoで言語メタデータがなくても日本語を日本語へ翻訳しない', async () => {
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'auto', myLang: 'ja' })
    listenSessions[0].emit({
      utteranceId: 'ja-auto',
      text: 'これは日本語の発話です。',
      isFinal: true,
      startMs: 0,
      endMs: 800
    })
    await flush()
    expect(translateCalls).toEqual([])
    expect(pipeline.getStore().finalSegments()[0].lang).toBe('ja')
  })
})

describe('R17: 非同期話者判定後も原文identityを保持', () => {
  it('先行finalとは別IDのpartialを同じIDのfinalへ置換する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'ja', myLang: 'en' })

    listenSessions[0].emit({
      utteranceId: 'u2',
      text: '後半',
      isFinal: false,
      lang: 'ja',
      startMs: 1_000
    })
    listenSessions[0].emit({
      utteranceId: 'u1',
      text: '前半',
      isFinal: true,
      lang: 'ja',
      speaker: 'S1',
      startMs: 0,
      endMs: 900
    })
    listenSessions[0].emit({
      utteranceId: 'u2',
      text: '後半',
      isFinal: true,
      lang: 'ja',
      speaker: 'S1',
      startMs: 1_000,
      endMs: 1_400
    })

    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ id: 'remote:g1:u1', text: '前半' }),
      expect.objectContaining({ id: 'remote:g1:u2', text: '後半' })
    ])
    expect(sentSegments(send).at(-1)).toMatchObject({id:'remote:g1:u2',isFinal:true})
  })
})

describe('S1-14: OpenAI直結remoteの製品発話確定', () => {
  it('provider completedを即翻訳せず、逆順を戻して近接断片をまとめてから確定する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    setListenSttName('openai-realtime-stt')
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'ja', myLang: 'en' })

    // 最初のdeltaで音声クロックをanchorし、completedだけを逆順で届ける。
    listenSessions[0].emit({
      utteranceId: 'early',
      text: '前半',
      isFinal: false,
      lang: 'ja',
      startMs: 0
    })
    listenSessions[0].emit({
      utteranceId: 'later',
      text: '後半。',
      isFinal: true,
      lang: 'ja',
      speaker: 'S1',
      startMs: 1_000,
      endMs: 1_400
    })
    listenSessions[0].emit({
      utteranceId: 'early',
      text: '前半',
      isFinal: true,
      lang: 'ja',
      speaker: 'S1',
      startMs: 0,
      endMs: 900
    })

    expect(pipeline.getStore().finalSegments()).toEqual([])
    expect(translateCalls).toEqual([])
    vi.advanceTimersByTime(1_800)
    await flush()
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ text: '前半後半。', isFinal: true })
    ])
    expect(translateCalls).toEqual([{ text: '前半後半。', targetLang: 'en' }])
  })
})

describe('S13-1/R20: スレッド初期化', () => {
  it('セグメント・文脈を破棄し、会議ブリーフ(S2-10)は保持する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.setBrief({
      agenda: '価格戦略',
      participants: '山田',
      myRole: '',
      glossary: [{ term: 'PMF', translation: 'プロダクトマーケットフィット' }]
    })

    listenSessions[0].emit({ utteranceId: 'u1', text: 'hello', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    await flush()
    expect(pipeline.getStore().finalSegments()).toHaveLength(1)

    await pipeline.resetThread('meeting-test-2')

    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    expect(pipeline.getStore().brief.agenda).toBe('価格戦略')
    expect(pipeline.getStore().brief.glossary).toHaveLength(1)
    // rendererへ空のLiveMinutesを通知して表示を初期化する
    expect(send).toHaveBeenCalledWith(
      IPC.M2R.LIVE_MINUTES,
      expect.objectContaining({ currentIssue: '', points: [] })
    )
  })

  it('初期化前に走っていた翻訳結果を新スレッドへ混入させない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({ utteranceId: 'u1', text: 'old thread', isFinal: true, lang: 'en', startMs: 0, endMs: 900 })
    await pipeline.resetThread('meeting-test-2') // 翻訳ジョブ完了前に初期化
    await flush()

    expect(pipeline.getStore().finalSegments()).toHaveLength(0)
    // 旧スレッドのセグメントはUIへ流れていても、初期化後のstoreへは入らない
    expect(sentSegments(send).every((seg) => seg.text === 'old thread')).toBe(true)
  })
})

describe('S17-5: S-T segmentのListen/ContextStore合流', () => {
  it('同一IDのpartialを即時IPC配信し、finalだけを議事録文脈に記録する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await pipeline.setLangsLive({myLang:'ja',meetingLang:'en'})

    pipeline.addSpeakTranscript({
      id: 'st-me-test-0',
      source: '予算を確認',
      spoken: 'Review the budget',
      isFinal: false
    })
    expect(pipeline.getStore().finalSegments()).toHaveLength(0)

    pipeline.addSpeakTranscript({
      id: 'st-me-test-0',
      source: '予算を確認します。',
      spoken: 'I will review the budget.',
      isFinal: true
    })

    const emitted = sentSegments(send).filter((segment) => segment.id === 'st-me-test-0')
    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toMatchObject({ isFinal: false, text: '予算を確認' })
    expect(emitted[1]).toMatchObject({
      isFinal: true,
      text: '予算を確認します。',
      translations: { en: 'I will review the budget.' }
    })
    expect(pipeline.getStore().finalSegments()).toEqual([emitted[1]])
  })
})

describe('S19-3/S19-4: LogArbiter書き込み一元化と壁時計変換', () => {
  it('AI送出区間内の送出訳エコーをremote finalから除外する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win, () => [{ startMs: 99_000, endMs: 99_500 }])
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    pipeline.addSpeakTranscript({
      id: 'st-me-echo-source',
      source: '私は鈴木拓です',
      spoken:
        "Um, my name is Taku Tsudzuki, and I have a lovely little daughter and a lovely little wife, and I'm a thirty-three-year-old man living the best days of my life.",
      isFinal: true
    })
    listenSessions[0].emit({
      utteranceId: 'remote-echo',
      text: 'My name is Taku Suzuki.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'remote:g1:remote-echo' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id.endsWith(':remote-echo'))).toBe(false)
  })

  it('採択済みremote原文と一致するS-T final(マイク混入)を除外しpartialも消す', async () => {
    // S19-1(v2): 照合対象は相手の原文のみ。訳文は音声再生されない(R19)ため
    // マイクへ混入し得ず、含めると同話題同言語のme発言が語彙重なりで誤爆する(V8実証)
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-source',
      text: 'Do you have any pets? What is her name?',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    await flush()
    vi.setSystemTime(201_000)
    pipeline.addSpeakTranscript({
      id: 'st-reverse',
      source: 'Do you have any pets',
      spoken: '',
      isFinal: false
    })
    pipeline.addSpeakTranscript({
      id: 'st-reverse',
      source: 'Do you have any pets',
      spoken: '',
      isFinal: true
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'st-reverse' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'st-reverse')).toBe(false)
  })

  it('相手の訳文との語彙重なりだけではS-T finalを除外しない(同話題の正当なme発言)', async () => {
    // E2E V8退行の再現: remote原文の訳(ja)と語彙が重なるja発言は正当。訳文は照合対象外
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-budget',
      text: 'The quarterly budget review is scheduled for next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    await flush()
    vi.setSystemTime(301_000)
    pipeline.addSpeakTranscript({
      id: 'st-topic',
      source: '来週の金曜日に予算のレビューを行います',
      spoken: 'We will review the budget next Friday.',
      isFinal: true
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'st-topic' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id === 'st-topic')).toBe(true)
  })

  it('採択済みremote原文と一致するme-whisper finalも同じ調停経路で除外する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(250_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[0].emit({
      utteranceId: 'remote-question',
      text: 'Do you have any pets?',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    vi.setSystemTime(251_000)
    listenSessions[1].emit({
      utteranceId: 'me-reverse',
      text: 'Do you have any pets',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'me:g1:me-reverse' })
    expect(pipeline.getStore().finalSegments().some((seg) => seg.id.endsWith(':me-reverse'))).toBe(
      false
    )
  })

  it('スピーカー回り込みのme finalがremoteより先着しても、remote確定時に重複を取り除く', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(260_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    listenSessions[1].emit({
      utteranceId: 'me-speaker-leak',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ id: 'me:g1:me-speaker-leak' })
    ])

    vi.setSystemTime(260_500)
    listenSessions[0].emit({
      utteranceId: 'remote-system-audio',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 1_000,
      endMs: 2_000
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-speaker-leak'
    })
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ id: 'remote:g1:remote-system-audio' })
    ])
  })

  it('同じ音声時刻のremote finalが推論待ちで20秒遅着しても、先着me echoを取り除く', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(270_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    const remoteFrame = Buffer.from(acousticFrame(0))
    const micFrame = Buffer.from(acousticFrame(0, 0.2))
    pipeline.pushAudio(remoteFrame.buffer.slice(remoteFrame.byteOffset, remoteFrame.byteOffset + remoteFrame.byteLength))
    pushCapturedMyAudio(
      pipeline,
      micFrame.buffer.slice(micFrame.byteOffset, micFrame.byteOffset + micFrame.byteLength)
    )
    for (let i = 1; i < 10; i++) {
      pipeline.pushAudio(acousticFrame(i))
      pushCapturedMyAudio(pipeline, acousticFrame(i, 0.2))
    }
    expect((listenSessions[0].sendAudio.mock.calls[0][0] as Buffer).equals(remoteFrame)).toBe(true)
    expect((listenSessions[1].sendAudio.mock.calls[0][0] as Buffer).equals(micFrame)).toBe(true)

    listenSessions[1].emit({
      utteranceId: 'me-delayed-echo',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })

    // remote推論を待つ間に別の正当なme finalが来る。旧実装はlastFinalだけを
    // 再判定するため、ひとつ前のechoを永続化したまま取り逃がした。
    vi.setSystemTime(280_000)
    listenSessions[1].emit({
      utteranceId: 'me-after-echo',
      text: '少し音量を下げます',
      isFinal: true,
      lang: 'ja',
      startMs: 3_000,
      endMs: 4_000
    })

    vi.setSystemTime(290_000)
    listenSessions[0].emit({
      utteranceId: 'remote-delayed-source',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-delayed-echo'
    })
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ id: 'me:g1:me-after-echo' }),
      expect.objectContaining({ id: 'remote:g1:remote-delayed-source' })
    ])
  })

  it('同じ音声時刻でも本文が異なるquiet genuine meはremote遅着後も保持する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new ArrayBuffer(1_600))
    pushCapturedMyAudio(pipeline, new ArrayBuffer(1_600))

    listenSessions[1].emit({
      utteranceId: 'me-quiet-genuine',
      text: '少し音量を下げます',
      isFinal: true,
      lang: 'ja',
      startMs: 0,
      endMs: 2_000
    })
    vi.setSystemTime(320_000)
    listenSessions[0].emit({
      utteranceId: 'remote-loud',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 2_000
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-quiet-genuine'
    })
    expect(pipeline.getStore().finalSegments()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'me:g1:me-quiet-genuine' }),
      expect.objectContaining({ id: 'remote:g1:remote-loud' })
    ]))
  })

  it('同時刻・同文でも音響的に独立した本物meをsemantic一致だけで削除しない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(325_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    for (let i = 0; i < 10; i++) {
      pipeline.pushAudio(acousticFrame(i))
      pushCapturedMyAudio(pipeline, independentAcousticFrame(i))
    }
    listenSessions[0].emit({
      utteranceId: 'remote-same-words',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })
    listenSessions[1].emit({
      utteranceId: 'me-independent-same-words',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-independent-same-words'
    })
    expect(pipeline.getStore().finalSegments()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'remote:g1:remote-same-words' }),
      expect.objectContaining({ id: 'me:g1:me-independent-same-words' })
    ]))
  })

  it('同じ本文でも音声区間が離れた本物の復唱を到着壁時計だけで削除しない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(330_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new ArrayBuffer(1_600))
    pushCapturedMyAudio(pipeline, new ArrayBuffer(1_600))

    listenSessions[0].emit({
      utteranceId: 'remote-earlier-audio',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 2_000
    })
    vi.setSystemTime(330_500)
    listenSessions[1].emit({
      utteranceId: 'me-later-genuine-repeat',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 40_000,
      endMs: 42_000
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-later-genuine-repeat'
    })
    expect(pipeline.getStore().finalSegments()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'remote:g1:remote-earlier-audio' }),
      expect.objectContaining({ id: 'me:g1:me-later-genuine-repeat' })
    ]))
  })

  it('逐次通訳の取込停止後もme音声時計を会議時刻へ戻し、過去remoteとの誤照合を防ぐ', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(390_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new ArrayBuffer(1_600))
    pushCapturedMyAudio(pipeline, new ArrayBuffer(1_600))

    listenSessions[0].emit({
      utteranceId: 'remote-before-pause',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 50
    })
    pipeline.setSpeakPhase('recording')
    await vi.advanceTimersByTimeAsync(5_000)
    pushCapturedMyAudio(pipeline, new ArrayBuffer(1_600)) // route gate: STT音声時計へは入らない
    pipeline.setSpeakPhase('idle')
    for (let i = 0; i < 10; i++) {
      pipeline.pushAudio(acousticFrame(i))
      pushCapturedMyAudio(pipeline, acousticFrame(i, 0.2))
    }
    listenSessions[1].emit({
      utteranceId: 'me-after-pause',
      text: 'Please confirm the schedule.',
      isFinal: true,
      lang: 'en',
      startMs: 50,
      endMs: 100
    })

    expect(send).not.toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-after-pause'
    })
    expect(pipeline.getStore().finalSegments()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'remote:g1:remote-before-pause' }),
      expect.objectContaining({ id: 'me:g1:me-after-pause' })
    ]))
  })

  it('取込停止後の同時刻remote speaker bleedはpiecewise時計で引き続き除外する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(420_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new ArrayBuffer(1_600))
    pushCapturedMyAudio(pipeline, new ArrayBuffer(1_600))
    pipeline.setSpeakPhase('recording')
    await vi.advanceTimersByTimeAsync(5_000)
    pipeline.setSpeakPhase('idle')
    for (let i = 0; i < 10; i++) {
      pipeline.pushAudio(acousticFrame(i))
      pushCapturedMyAudio(pipeline, acousticFrame(i, 0.2))
    }

    listenSessions[0].emit({
      utteranceId: 'remote-after-pause',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 50,
      endMs: 550
    })
    listenSessions[1].emit({
      utteranceId: 'me-bleed-after-pause',
      text: 'The quarterly budget review starts next Friday.',
      isFinal: true,
      lang: 'en',
      startMs: 50,
      endMs: 550
    })

    expect(send).toHaveBeenCalledWith(IPC.M2R.TRANSCRIPT_REMOVE, {
      id: 'me:g1:me-bleed-after-pause'
    })
    expect(pipeline.getStore().finalSegments()).toEqual([
      expect.objectContaining({ id: 'remote:g1:remote-after-pause' })
    ])
  })

  /**
   * S1-13(v2): 音声クロックは発話の前後関係を持つので基本はそのまま使うが、壁時計から
   * 大きく遅れた(= フレーム抑止などでクロックが進まなかった)ときはアンカーを取り直す。
   * 取り直さないと、遅れが会議中に蓄積して自分の行が過去の相手の行より上に出る。
   */
  it('音声クロックが壁時計から大きく遅れたらアンカーを取り直す', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(300_000)
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })

    vi.setSystemTime(310_000)
    listenSessions[0].emit({
      utteranceId: 'clock-1',
      text: 'first',
      isFinal: true,
      lang: 'en',
      speaker: 'S1',
      startMs: 50_000,
      endMs: 50_500
    })
    vi.setSystemTime(330_000)
    listenSessions[0].emit({
      utteranceId: 'clock-2',
      text: 'second',
      isFinal: true,
      lang: 'en',
      speaker: 'S2',
      startMs: 51_000,
      endMs: 51_500
    })

    const segments = [
      ...new Map(
        sentSegments(send)
          .filter((seg) => seg.id.includes(':clock-') && seg.isFinal)
          .map((seg) => [seg.id, seg])
      ).values()
    ]
    // 1 件目: 壁時計 +10s でアンカー。2 件目: 音声クロックは +1s しか進んでいないのに壁時計は
    // +20s 進んだ(= 19s の遅れ)ので取り直し、表示は壁時計どおり +30s になる
    expect(segments.map((seg) => seg.startMs)).toEqual([10_000, 30_000])
    expect(segments.map((seg) => seg.endMs)).toEqual([10_500, 30_500])
  })
})

describe('S1-13 final mutation owns all projections', () => {
  it('a rejected replacement removes the accepted source from both transcript and context', async () => {
    const send = vi.fn()
    const pipeline = new ListenPipeline(() => ({ webContents: { send } }) as unknown as BrowserWindow)
    await flush()
    await pipeline.start({ meetingLang: 'ja', myLang: 'ja' })
    listenSessions[0].emit({ utteranceId: 'replace', text: '次回は金曜日に確認します。', isFinal: true, lang: 'ja', startMs: 0, endMs: 900 })
    await flush()
    expect(pipeline.getTranscriptSegments()).toHaveLength(1)
    listenSessions[0].emit({ utteranceId: 'replace', text: 'ご視聴ありがとうございました。', isFinal: true, lang: 'ja', startMs: 0, endMs: 900 })
    await flush()
    expect(pipeline.getTranscriptSegments()).toEqual([])
    expect(pipeline.getStore().finalSegments()).toEqual([])
  })
})


it('S1-13 same-ID final corrections replace, and retries do not duplicate, original evidence', async () => {
  const pipeline = new ListenPipeline(() => null)
  await flush()
  await pipeline.start({ meetingLang: 'ja', myLang: 'ja' })
  const event = { utteranceId: 'same-final', isFinal: true, lang: 'ja', startMs: 0, endMs: 900 }
  listenSessions[0].emit({ ...event, text: '予算は十万円です。' })
  await flush()
  listenSessions[0].emit({ ...event, text: '予算は百万円です。' })
  await flush()
  listenSessions[0].emit({ ...event, text: '予算は百万円です。' })
  await flush()
  expect(pipeline.getStore().finalSegments().map(segment => segment.text)).toEqual(['予算は百万円です。'])
})

it('R17 cloud self-lane assembles a split negation before one final translation', async () => {
  vi.useFakeTimers()
  setListenSttName('openai-realtime-stt')
  const pipeline = new ListenPipeline(() => null)
  await flush()
  await pipeline.start({meetingLang:'zh',myLang:'en'})
  listenSessions[1].emit({utteranceId:'negation',text:'We cannot',isFinal:true,lang:'en',startMs:0,endMs:800})
  await flush()
  expect(translateCalls).toEqual([])
  listenSessions[1].emit({utteranceId:'continuation',text:'let them have it.',isFinal:true,lang:'en',startMs:900,endMs:1800})
  await vi.advanceTimersByTimeAsync(2000)
  expect(translateCalls).toEqual([{text:'We cannot let them have it.',targetLang:'zh'}])
})

it.each([true,false])('R17 buffered self-lane final rechecks acoustic echo at commit (correlated=%s)', async correlated => {
  vi.useFakeTimers()
  setListenSttName('openai-realtime-stt')
  const pipeline=new ListenPipeline(()=>null)
  await flush();await pipeline.start({meetingLang:'en',myLang:'en'})
  for(let i=0;i<20;i++){
    pipeline.pushAudio(acousticFrame(i))
    pushCapturedMyAudio(pipeline,correlated?acousticFrame(i):independentAcousticFrame(i))
    await vi.advanceTimersByTimeAsync(50)
  }
  listenSessions[1].emit({utteranceId:'me-a',text:'The quarterly budget',isFinal:true,lang:'en',startMs:0,endMs:450})
  await vi.advanceTimersByTimeAsync(100)
  listenSessions[0].emit({utteranceId:'remote',text:'The quarterly budget review starts next Friday.',isFinal:true,lang:'en',startMs:0,endMs:1000})
  await vi.advanceTimersByTimeAsync(100)
  listenSessions[1].emit({utteranceId:'me-b',text:'review starts next Friday.',isFinal:true,lang:'en',startMs:500,endMs:1000})
  await vi.advanceTimersByTimeAsync(2500)
  expect(pipeline.getStore().finalSegments().filter(s=>s.speaker==='me')).toHaveLength(correlated?0:1)
})

it('R17 Stop flushes self-lane even when remote assembly fails', async () => {
  const pipeline=new ListenPipeline(()=>null)
  await flush();await pipeline.start({meetingLang:'ja',myLang:'ja'})
  vi.spyOn((pipeline as any).remoteAssembler,'flush').mockImplementation(()=>{throw new Error('remote persistence unavailable')})
  const myFlush=vi.spyOn((pipeline as any).myAssembler,'flush')
  await pipeline.stop()
  expect(myFlush).toHaveBeenCalledTimes(2)
})


describe('S39-10/S69-2 Boost端末内STTの入場と字幕', () => {
  it('zh/jaのApple STTと端末内翻訳、cloud議事録で入場できる', async () => {
    setListenSttName('apple-speech')
    const pipeline = new ListenPipeline(() => null)
    await flush()
    await pipeline.start({ meetingLang: 'zh', myLang: 'ja' })
    await flush()
    expect(pipeline.processingLaneSnapshot()).toEqual({
      remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud'
    })
    expect(pipeline.cloudCoreReady()).toBe(true)
    listenSessions[0].emit({ utteranceId: 'zh-local', text: '我们明天开会。', lang: 'zh', isFinal: true, startMs: 0, endMs: 1000 })
    await flush()
    expect(translateCalls).toContainEqual({ text: '我们明天开会。', targetLang: 'ja' })
    pipeline.setSessionStamp('')
    await pipeline.stop()
  })
})
