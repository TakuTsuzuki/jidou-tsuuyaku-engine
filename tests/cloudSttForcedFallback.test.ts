import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { AppStatus } from '@shared/types'
import { operationalNoticeText } from '@shared/uiMessages'
import type { SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

/**
 * S52-2: 接続後エラーが恒常化したときのwhisper強制縮退。
 * クォータ枯渇・支払失効はWS確立自体は成功するため、start失敗ベースの縮退(S32-1)では
 * 捕まらず、onRemoteSessionError→リトライ→再びopenaiの無限循環になっていた
 * (生きたwhisperがあるのに会議全体が文字起こし不能+試行ごとにジャーナル音声を喪失)。
 * 「確立成功後、転写イベント0のままエラー死」が連続N回(config)続いたら、既存の
 * forceLocal継ぎ目(createListenStt)経由で会議の残りをローカルwhisperへ強制する。
 */

const sttMock = vi.hoisted(() => ({
  calls: [] as Array<{ diarize?: boolean; forceLocal?: boolean }>,
  sessions: [] as Array<{
    opts: SttSessionOptions
    emit: (e: unknown) => void
    fail: (err: Error) => void
  }>,
  reset(): void {
    this.calls.length = 0
    this.sessions.length = 0
  }
}))

vi.mock('../src/main/pipeline/stt', () => ({
  isLocalSttProviderName: (name: string) => name === 'local-whisper' || name === 'apple-speech',
  createListenStt: (opts?: { diarize?: boolean; forceLocal?: boolean }) => ({
    // whisper以外の名前=クラウド系として予算計上される(listen側はprovider.nameで判定)
    name: opts?.forceLocal ? 'local-whisper' : 'openai-realtime-stt',
    async start(sessionOpts: SttSessionOptions) {
      sttMock.calls.push({ diarize: opts?.diarize, forceLocal: opts?.forceLocal })
      const session = {
        opts: sessionOpts,
        sendAudio: vi.fn(),
        flush: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
        emit: (e: unknown) => sessionOpts.onEvent(e as never),
        fail: (err: Error) => sessionOpts.onError(err)
      }
      sttMock.sessions.push(session)
      return session
    }
  })
}))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    replaceLlm(): void {}

    async update(): Promise<object> {
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }
  }
}))

import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'
import { config } from '../src/main/config'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

const remoteCalls = (): Array<{ diarize?: boolean; forceLocal?: boolean }> =>
  sttMock.calls.filter((call) => call.diarize)

const lastRemoteSession = (): (typeof sttMock.sessions)[number] => {
  const remote = sttMock.sessions.filter((s) => (s.opts.channel ?? 'remote') === 'remote')
  return remote[remote.length - 1]
}

/** remoteセッションをイベント0のままエラー死させ、リトライで次が立つまで進める */
async function failRemoteAndRetry(err = new Error('insufficient_quota')): Promise<void> {
  lastRemoteSession().fail(err)
  await flush()
  await vi.advanceTimersByTimeAsync(config.listen.stt.retry.delaysMs[0] + 100)
  await flush()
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

describe('S52-2 接続後エラー恒常化時のwhisper強制縮退', () => {
  let send: ReturnType<typeof vi.fn>
  let pipeline: ListenPipeline

  beforeEach(async () => {
    vi.useFakeTimers()
    sttMock.reset()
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
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('イベント0のエラー死が連続N回でforceLocal起動へ切り替え、ユーザーへ1回通知する', async () => {
    const budget = config.listen.stt.retry.forceLocalAfterNoEventFailures
    for (let i = 0; i < budget; i++) {
      expect(remoteCalls().at(-1)?.forceLocal).toBeFalsy()
      await failRemoteAndRetry()
    }
    // 予算超過後の再起動はwhisper強制
    expect(remoteCalls().at(-1)?.forceLocal).toBe(true)
    const switched = statusMessages(send).filter((m) => m.includes('ローカル文字起こしへ切り替え'))
    expect(switched.length).toBe(1)
  })

  it('切替後はme(自分ch)セッションの再起動もforceLocalになる(会議単位の強制)', async () => {
    const budget = config.listen.stt.retry.forceLocalAfterNoEventFailures
    for (let i = 0; i < budget; i++) await failRemoteAndRetry()
    const before = sttMock.calls.length
    // meセッションを殺す→ヘルスチェック(2秒周期+バックオフ)が再起動する
    const me = sttMock.sessions.find((s) => s.opts.channel === 'my')
    me?.fail(new Error('insufficient_quota'))
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    const meRestarts = sttMock.calls.slice(before).filter((c) => !c.diarize)
    expect(meRestarts.length).toBeGreaterThan(0)
    expect(meRestarts.every((c) => c.forceLocal === true)).toBe(true)
  })

  it('転写イベントを1つでも受けたらstreakはリセットされ、切替は起きない', async () => {
    const budget = config.listen.stt.retry.forceLocalAfterNoEventFailures
    for (let i = 0; i < budget - 1; i++) await failRemoteAndRetry()
    // 予算残り1の状態で、現セッションが転写イベントを受ける=予算全回復
    lastRemoteSession().emit({
      utteranceId: 'u1',
      text: 'hello there',
      isFinal: false,
      lang: 'en',
      startMs: 0
    })
    await flush()
    for (let i = 0; i < budget - 1; i++) await failRemoteAndRetry()
    expect(remoteCalls().every((c) => !c.forceLocal)).toBe(true)
    expect(statusMessages(send).some((m) => m.includes('ローカル文字起こしへ切り替え'))).toBe(false)
  })

  it('停止→開始で強制は解除され、次の会議はまたクラウドから試す', async () => {
    const budget = config.listen.stt.retry.forceLocalAfterNoEventFailures
    for (let i = 0; i < budget; i++) await failRemoteAndRetry()
    expect(remoteCalls().at(-1)?.forceLocal).toBe(true)
    await pipeline.stop()
    await flush()
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await flush()
    expect(remoteCalls().at(-1)?.forceLocal).toBeFalsy()
  })

  it('refreshProviders(キー再設定等)でも強制は解除される', async () => {
    const budget = config.listen.stt.retry.forceLocalAfterNoEventFailures
    for (let i = 0; i < budget; i++) await failRemoteAndRetry()
    expect(remoteCalls().at(-1)?.forceLocal).toBe(true)
    await pipeline.refreshProviders()
    await flush()
    // 強制解除後のエラー死は再び予算1から数え直す=次の再起動はクラウドから
    await failRemoteAndRetry()
    expect(remoteCalls().at(-1)?.forceLocal).toBeFalsy()
  })
})
