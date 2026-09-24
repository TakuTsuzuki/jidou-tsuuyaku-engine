import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import {
  listenSessions,
  remoteListenStartAttempts,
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
    .map(([, status]) => {
      const value = status as AppStatus
      return value.notice ? operationalNoticeText(value.notice.messageId, 'ja') : value.message
    })
    .filter((m): m is string => typeof m === 'string')
}

function noticeIds(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.STATUS)
    .map(([, status]) => (status as AppStatus).notice?.messageId as string | undefined)
    .filter((id): id is string => typeof id === 'string')
}

async function startedPipeline(
  langs: { meetingLang: 'en' | 'zh'; myLang: 'ja' | 'ko' } = {
    meetingLang: 'en',
    myLang: 'ja'
  }
): Promise<{ pipeline: ListenPipeline; send: ReturnType<typeof vi.fn> }> {
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  const pipeline = new ListenPipeline(() => win)
  await pipeline.start(langs)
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
    // 監査 2026-09-24(B3): 旧検査は半角括弧で探しており、公開される全角の文と一致しなかった
    expect(noticeIds(send)).not.toContain('interpretation-route-recovered')
  })

  it('S7-8: 強制復帰時にSpeak復旧コールバックを呼ぶ', async () => {
    const onForceResume = vi.fn()
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win, { onForceResume })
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
    // 監査 2026-09-24(B3): 旧検査は半角括弧で探しており、公開される全角の文と一致しなかった
    expect(noticeIds(send)).not.toContain('interpretation-route-recovered')
  })

  it('speaking固着は30秒で強制復帰しmeが再び流れる(フェーズウォッチドッグの保険)', async () => {
    const { pipeline, send } = await startedPipeline()

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushMyAudio(frame())

    expect(listenSessions[1].sendAudio).toHaveBeenCalledTimes(1)
    expect(statusMessages(send).some((m) => m.includes('通訳モードを自動復帰しました'))).toBe(true)
  })

  it('D-10: 既知尺40秒の訳を再生中(speak側の期限=45秒)は、30秒の保険で通訳を切らない', async () => {
    const send = vi.fn()
    const forceResume = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win, { onForceResume: forceResume })
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const deadline = Date.now() + 45_000
    pipeline.setSpeakWatchdogDeadline(() => deadline)

    pipeline.setSpeakPhase('speaking')
    await vi.advanceTimersByTimeAsync(31_000)
    pipeline.pushAudio(frame())
    expect(forceResume).not.toHaveBeenCalled()
    expect(statusMessages(send).some((m) => m.includes('通訳モードを自動復帰しました'))).toBe(false)

    // speak 自身の期限(+再生余裕)を過ぎても speaking のまま=状態機械の固着。ここで初めて保険が働く
    await vi.advanceTimersByTimeAsync(20_000)
    pipeline.pushAudio(frame())
    expect(forceResume).toHaveBeenCalledTimes(1)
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
    // 監査 2026-09-24(B3): 旧検査は半角括弧で探しており、公開される全角の文と一致しなかった
    expect(noticeIds(send)).not.toContain('interpretation-route-recovered')
  })
})

describe('S1-12/LF-14: STT自動復帰(有界バックオフ+ジャーナル追い付き)', () => {
  it('T131/CORE-5: zh→koで成功と死亡を6回以上繰り返しても連続失敗予算を持ち越さず復帰する', async () => {
    const { pipeline, send } = await startedPipeline({ meetingLang: 'zh', myLang: 'ko' })

    for (let cycle = 0; cycle < 6; cycle++) {
      const current = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
      current.fail(new Error(`died-${cycle}`))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 0, exhausted: false })
    }

    const revived = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    expect(revived.opts.language).toBe('zh')
    revived.emit({
      utteranceId: 'zh-recovered',
      text: '会议继续进行。',
      isFinal: true,
      lang: 'zh',
      startMs: 0,
      endMs: 1_000
    })

    expect(remoteListenStartAttempts).toBe(7)
    expect(send).toHaveBeenCalledWith(
      IPC.M2R.TRANSCRIPT,
      expect.objectContaining({ text: '会议继续进行。', lang: 'zh', isFinal: true })
    )
  })

  it('T131: 連続5回の失敗後も60秒cadenceで再試行し、成功で通常状態へ戻る', async () => {
    const { pipeline, send } = await startedPipeline({ meetingLang: 'zh', myLang: 'ko' })

    setListenSttStartError(new Error('boom'))
    listenSessions[0].fail(new Error('died'))

    await vi.advanceTimersByTimeAsync(31_000)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })
    expect(remoteListenStartAttempts).toBe(6)
    expect(statusMessages(send).filter((m) => m.includes('自動で再試行を続けます'))).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(59_999)
    expect(remoteListenStartAttempts).toBe(6)
    await vi.advanceTimersByTimeAsync(1)
    expect(remoteListenStartAttempts).toBe(7)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })

    setListenSttStartError(null)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(remoteListenStartAttempts).toBe(8)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 0, exhausted: false })
    expect(statusMessages(send).some((m) => m.includes('自動復帰しました'))).toBe(true)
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
    // 監査 2026-09-24: 公開通知は固定文へ写されるため、生の文言ではなくmessageIdで否定する
    expect(noticeIds(send)).not.toContain('audio-journal-overflow')
  })

  it('L5/S1-12: 容量超の障害で溢れた欠落は、汎用のマイク通知ではなく専用通知として1回だけ知らせる', async () => {
    const { pipeline, send } = await startedPipeline()

    setListenSttStartError(new Error('boom'))
    listenSessions[0].fail(new Error('died'))
    // 容量120秒=2400フレームを100フレーム(約5秒)超える
    for (let i = 0; i < 2_500; i++) pipeline.pushAudio(frame())

    setListenSttStartError(null)
    await vi.advanceTimersByTimeAsync(10_000)
    const revived = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    expect(revived).not.toBe(listenSessions[0])
    expect(revived.sendAudio).toHaveBeenCalledTimes(2_400)
    expect(noticeIds(send).filter((id) => id === 'audio-journal-overflow')).toHaveLength(1)
    expect(noticeIds(send)).not.toContain('audio-input-issue')
    expect(statusMessages(send)).toContain(operationalNoticeText('audio-journal-overflow', 'ja'))

    // 同じ会議中の2回目の溢れで通知を連発しない
    setListenSttStartError(new Error('boom again'))
    revived.fail(new Error('died again'))
    for (let i = 0; i < 2_500; i++) pipeline.pushAudio(frame())
    setListenSttStartError(null)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(noticeIds(send).filter((id) => id === 'audio-journal-overflow')).toHaveLength(1)
  })

  it('final前にsessionが死んでも、最後のfinal以降の未確定tailだけをbyte-exact再送する', async () => {
    const { pipeline, send } = await startedPipeline()
    const frames = Array.from({ length: 500 }, (_, index) => {
      const bytes = new Uint8Array(1_600)
      bytes.fill(index % 251)
      return bytes.buffer
    })
    for (const pcm of frames) pipeline.pushAudio(pcm)
    expect(listenSessions[0].sendAudio).toHaveBeenCalledTimes(500)
    listenSessions[0].emit({
      utteranceId: 'already-final',
      text: 'already committed',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 20_000
    })

    // 推論hang後のfailureでも、再送時刻はerror発生時刻から逆算せずcapture時刻を保持する。
    await vi.advanceTimersByTimeAsync(30_000)
    listenSessions[0].fail(new Error('inference died before next final'))
    // failure callbackはrewindより先に旧世代を無効化する。close/queueから遅れて来た
    // finalは保存されず、同じPCMの新世代再送と二重化しない。
    listenSessions[0].emit({
      utteranceId: 'late-old-generation',
      text: 'late stale text',
      isFinal: true,
      lang: 'en',
      startMs: 20_000,
      endMs: 25_000
    })
    expect(pipeline.getStore().finalSegments()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ text: 'late stale text' })])
    )
    await vi.advanceTimersByTimeAsync(1_000)
    const revived = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    expect(revived).not.toBe(listenSessions[0])
    expect(revived.sendAudio).toHaveBeenCalledTimes(100)
    for (let i = 0; i < 100; i++) {
      expect((revived.sendAudio.mock.calls[i][0] as Buffer).equals(Buffer.from(frames[i + 400]))).toBe(true)
    }

    // 確定済み20秒は新世代へ送られないので、再認識の文言が変わっても
    // 同一laneに重複/矛盾文を生む入力自体が存在しない。
    send.mockClear()
    revived.emit({
      utteranceId: 'previously-unfinalized-tail',
      text: 'new recovered tail',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 5_000
    })
    expect(pipeline.getStore().finalSegments()).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'already committed' }),
      expect.objectContaining({ text: 'new recovered tail' })
    ]))
  })

  it('意味層gateで非表示にしたfinalもaudio ackとして進め、それ以前を再送しない', async () => {
    const { pipeline } = await startedPipeline()
    const frames = Array.from({ length: 14 }, (_, index) => {
      const bytes = new Uint8Array(1_600)
      bytes.fill(index + 1)
      return bytes.buffer
    })
    for (const pcm of frames) pipeline.pushAudio(pcm)
    listenSessions[0].emit({
      utteranceId: 'noise-final',
      text: '[BLANK_AUDIO]',
      isFinal: true,
      lang: 'en',
      startMs: 0,
      endMs: 500
    })

    listenSessions[0].fail(new Error('died after gated final'))
    await vi.advanceTimersByTimeAsync(1_000)
    const revived = listenSessions.filter((session) => session.opts.channel === 'remote').at(-1)!
    expect(revived.sendAudio).toHaveBeenCalledTimes(4)
    for (let i = 0; i < 4; i++) {
      expect((revived.sendAudio.mock.calls[i][0] as Buffer).equals(Buffer.from(frames[i + 10]))).toBe(true)
    }
  })
})
