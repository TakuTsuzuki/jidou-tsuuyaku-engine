import { localProcessing } from '../src/shared/processingState'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { AppStatus } from '@shared/types'
import { operationalNoticeText } from '@shared/uiMessages'

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
// 字幕翻訳は常に端末内 Apple(S69-2)。本物の翻訳ヘルパーを起動しない(新しいノートの境界は訳の排水を待つ=L13)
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
import * as stt from '../src/main/pipeline/stt'
import { ListenPipeline } from '../src/main/listen'
import {
  buildRecordingStartInput,
  type AudioSettingsForRecordingStart
} from '../src/main/audio/recordingStartInput'
import { CaptureTapLifecycle } from '../src/main/runtimeAudioGate'
import { startRecordingCore } from '../src/main/audio/startRecordingCore'
import { resolveTranslationFeatureAvailability } from '../src/main/language/translationFeatureAvailability'
import { readCompositionRoot } from './helpers/compositionRoot'

const audioSettings: AudioSettingsForRecordingStart = {
  systemAudioPermission: 'required',
  tapReadyTimeoutMs: 10_000
}

function statusMessages(send: ReturnType<typeof vi.fn>): string[] {
  return send.mock.calls
    .filter(([channel]) => channel === IPC.M2R.STATUS)
    .map(([, status]) => {
      const value = status as AppStatus
      return value.notice ? operationalNoticeText(value.notice.messageId, 'ja') : value.message
    })
    .filter((message): message is string => typeof message === 'string')
}

beforeEach(() => {
  vi.useFakeTimers()
  resetListenSttMock()
  resetLlmMock(null)
  resetSettingsMock()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('LF-13 buildRecordingStartInput', () => {
  it('keeps the Start input audio-only so language cannot diverge from ListenOptions', () => {
    expect(buildRecordingStartInput(audioSettings)).toEqual(audioSettings)
    expect(buildRecordingStartInput(audioSettings)).not.toHaveProperty('sttHint')
  })
})

describe('LF-14 Start core: STTは録音の必須gateではない', () => {
  const coreInput = {
    systemAudioPermission: 'required' as const,
    tapReadyTimeoutMs: 10_000 as const
  }
  const status = (listening: boolean): AppStatus => ({
    listening,
    sttEngine: listening ? 'test-stt' : '-',
    sttReady: listening,
    translatorReady: false,
    processingState: localProcessing({ kind: 'checking' })
  })

  it('production handlerと同じownerでpermission→meeting/journal+STT→tapの順を守る', async () => {
    const order: string[] = []
    let current = status(false)
    const result = await startRecordingCore(coreInput, {
      currentStatus: () => current,
      ensurePermission: async () => { order.push('permission'); return true },
      prepareMeeting: () => order.push('meeting:prepare'),
      startListen: async () => {
        order.push('journal+stt:start')
        current = status(true)
        return current
      },
      startTap: async () => { order.push('tap:start'); return { ok: true, changed: true } },
      announceTapFailure: vi.fn(),
      rollback: vi.fn()
    })
    expect(result.listening).toBe(true)
    expect(order).toEqual(['permission', 'meeting:prepare', 'journal+stt:start', 'tap:start'])
  })

  it('permission拒否はListen/tapを起動せず同じhandlerを再試行できる', async () => {
    let current = status(false)
    const startListen = vi.fn()
    const startTap = vi.fn()
    const deps = {
      currentStatus: () => current,
      ensurePermission: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      prepareMeeting: vi.fn(),
      startListen: startListen.mockImplementation(async () => {
        current = status(true)
        return current
      }),
      startTap: startTap.mockResolvedValue({ ok: true, changed: true }),
      announceTapFailure: vi.fn(),
      rollback: vi.fn()
    }
    await expect(startRecordingCore(coreInput, deps)).resolves.toMatchObject({ listening: false })
    expect(startListen).not.toHaveBeenCalled()
    expect(startTap).not.toHaveBeenCalled()
    await expect(startRecordingCore(coreInput, deps)).resolves.toMatchObject({ listening: true })
  })

  it('Listenのjournal/probe失敗statusではtapを開始しない', async () => {
    const startTap = vi.fn()
    const result = await startRecordingCore(coreInput, {
      currentStatus: () => status(false),
      ensurePermission: vi.fn().mockResolvedValue(true),
      prepareMeeting: vi.fn(),
      startListen: vi.fn().mockResolvedValue(status(false)),
      startTap,
      announceTapFailure: vi.fn(),
      rollback: vi.fn()
    })
    expect(result.listening).toBe(false)
    expect(startTap).not.toHaveBeenCalled()
  })

  it.each(['permission_denied', 'tap_ready_timeout', 'tap_start_failed', 'stale'] as const)(
    'tap lifecycleの%sは起動済みListenをrollbackしretry可能にする',
    async (reason) => {
      const rollback = vi.fn().mockResolvedValue(status(false))
      const announceTapFailure = vi.fn()
      const result = await startRecordingCore(coreInput, {
        currentStatus: () => status(false),
        ensurePermission: vi.fn().mockResolvedValue(true),
        prepareMeeting: vi.fn(),
        startListen: vi.fn().mockResolvedValue(status(true)),
        startTap: vi.fn().mockResolvedValue({ ok: false, reason }),
        announceTapFailure,
        rollback
      })
      expect(result.listening).toBe(false)
      expect(announceTapFailure).toHaveBeenCalledTimes(1)
      expect(rollback).toHaveBeenCalledTimes(1)
    }
  )

  it('L2/CORE-2(監査 2026-09-24): 相手chのtapはBoostのsettle(afterCapture)を待たずに起動し、開始はsettle後に返る', async () => {
    const order: string[] = []
    let settle!: () => void
    const settled = new Promise<void>((resolve) => { settle = resolve })
    let resolved = false
    let listening = false
    const starting = startRecordingCore(coreInput, {
      currentStatus: () => status(listening),
      ensurePermission: vi.fn().mockResolvedValue(true),
      prepareMeeting: vi.fn(),
      startListen: vi.fn(async () => { order.push('listen'); listening = true; return status(true) }),
      startTap: vi.fn(async () => { order.push('tap'); return { ok: true as const, changed: true } }),
      afterCapture: vi.fn(async () => { order.push('settle-wait'); await settled }),
      announceTapFailure: vi.fn(),
      rollback: vi.fn()
    }).then((result) => { resolved = true; return result })
    await vi.waitFor(() => expect(order).toEqual(['listen', 'tap', 'settle-wait']))
    expect(resolved).toBe(false)
    settle()
    await expect(starting).resolves.toMatchObject({ listening: true })
  })

  it('L2: 本番のStartはBoostのsettleをtap起動より前に待たない', () => {
    const source = readFileSync(join(process.cwd(), 'src/main/runtime/AudioRuntime.ts'), 'utf8')
    const startListen = source.slice(source.indexOf('      startListen: async () => {'), source.indexOf('      startTap: async () => {'))
    expect(startListen).toContain('meetingStartedForBoost()')
    expect(startListen).not.toMatch(/await meetingStartedForBoost\(\)/u)
    expect(source).toMatch(/afterCapture: \(\) => boostMeetingStart/u)
  })

  it('listening中の再Startはproduction owner内でno-op', async () => {
    const ensurePermission = vi.fn()
    const result = await startRecordingCore(coreInput, {
      currentStatus: () => status(true),
      ensurePermission,
      prepareMeeting: vi.fn(),
      startListen: vi.fn(),
      startTap: vi.fn(),
      announceTapFailure: vi.fn(),
      rollback: vi.fn()
    })
    expect(result.listening).toBe(true)
    expect(ensurePermission).not.toHaveBeenCalled()
  })

  it('STT初回起動失敗でもlistening=trueでAudioJournalへ音声を保持する', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    setListenSttStartError(new Error('whisper model missing'))

    const status = await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new Int16Array(800).buffer as ArrayBuffer)

    expect(status.listening).toBe(true)
    expect(status.sttReady).toBe(false)
    expect(pipeline.listenFlow().remote.ingestFrames).toBe(1)
    expect(statusMessages(send).some((message) => message.includes('音声認識'))).toBe(true)
  })

  it('1/2/4/8/16秒の高速再試行後は60秒cadenceへ移り、自動再試行を止めない', async () => {
    const send = vi.fn()
    const win = { webContents: { send } } as unknown as BrowserWindow
    const pipeline = new ListenPipeline(() => win)
    setListenSttStartError(new Error('offline'))

    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    expect(remoteListenStartAttempts).toBe(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(remoteListenStartAttempts).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(remoteListenStartAttempts).toBe(2)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(remoteListenStartAttempts).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(remoteListenStartAttempts).toBe(3)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(remoteListenStartAttempts).toBe(4)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(remoteListenStartAttempts).toBe(5)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(remoteListenStartAttempts).toBe(6)

    expect(listenSessions).toHaveLength(0)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })
    expect(statusMessages(send).at(-1)).toContain('自動で再試行を続けます')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(pipeline.sttRetrySnapshot()).toEqual({ attempts: 5, exhausted: true })
    expect(remoteListenStartAttempts).toBe(7)
  })

  it('STT停止区間をmeeting journalへgapとして残し、手動再試行で復帰できる', async () => {
    const pipeline = new ListenPipeline(() => null)
    setListenSttStartError(new Error('offline'))
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await vi.advanceTimersByTimeAsync(31_100)

    expect(pipeline.sttGapSnapshot()).toMatchObject({ open: true })
    setListenSttStartError(null)
    await pipeline.retrySttManually()

    expect(pipeline.getStatus().sttReady).toBe(true)
    expect(pipeline.sttGapSnapshot()).toMatchObject({ open: false })
  })

  it('S1-12 a stale initial remote start cannot unready/retry over a successful model-ready retry', async () => {
    let releaseInitial!: () => void
    const initial = new Promise<void>(resolve => { releaseInitial = resolve })
    const create = stt.createListenStt
    let remoteStarts = 0
    vi.spyOn(stt, 'createListenStt').mockImplementation(options => {
      const provider = create(options)
      return { ...provider, start: async options => {
        const first = options.channel === 'remote' && remoteStarts++ === 0
        const session = await provider.start(options)
        if (first) await initial
        return session
      } }
    })
    const pipeline = new ListenPipeline(() => null)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    pipeline.pushAudio(new Int16Array(800).fill(1_000).buffer)
    // 音声資産の準備完了(prepareSpeechLanguages)が、元の起動待ちの間に手動再試行する。
    await pipeline.retrySttManually()
    const current = listenSessions.filter(session => session.opts.channel === 'remote').at(-1)!
    expect(current.sendAudio).toHaveBeenCalledOnce()
    releaseInitial()
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(pipeline.getStatus().sttReady).toBe(true)
    // The native trace returned V1 inference just after the spurious one-second retry.
    await vi.advanceTimersByTimeAsync(1_100)
    expect.soft(remoteListenStartAttempts).toBe(2)
    current.emit({ utteranceId: 'first', text: 'The budget review is on Friday.', isFinal: true,
      lang: 'en', startMs: 0, endMs: 50 })
    expect(pipeline.getStore().finalSegments().map(segment => segment.text))
      .toContain('The budget review is on Friday.')
  })

  it('S1-12 a stale initial my start cannot detach the replacement language session', async () => {
    let releaseInitial!: () => void
    const initial = new Promise<void>(resolve => { releaseInitial = resolve })
    const create = stt.createListenStt
    let myStarts = 0
    vi.spyOn(stt, 'createListenStt').mockImplementation(options => {
      const provider = create(options)
      return { ...provider, start: async options => {
        const first = options.channel === 'my' && myStarts++ === 0
        const session = await provider.start(options)
        if (first) await initial
        return session
      } }
    })
    const pipeline = new ListenPipeline(() => null)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'zh' })
    const current = listenSessions.filter(session => session.opts.channel === 'my').at(-1)!
    expect(current.opts.language).toBe('zh')
    releaseInitial()
    await vi.advanceTimersByTimeAsync(0)
    pipeline.pushMyAudio(new Int16Array(800).fill(1_000).buffer)
    expect(current.sendAudio).toHaveBeenCalledOnce()
    expect(current.close).not.toHaveBeenCalled()
  })

  it('listening中の再Startはno-opで既存status/sessionを返す', async () => {
    const pipeline = new ListenPipeline(() => null)
    await pipeline.refreshProviders()
    const first = await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const count = listenSessions.length
    const second = await pipeline.start({ meetingLang: 'ja', myLang: 'en' })
    expect(second).toEqual(first)
    expect(listenSessions).toHaveLength(count)
    expect(pipeline.getLangs()).toEqual({ meetingLang: 'en', myLang: 'ja' })
  })

  it('翻訳guard failureやbilling lane停止は録音/STT/journalを停止しない', async () => {
    const pipeline = new ListenPipeline(() => null)
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    const before = pipeline.getStatus()
    const guarded = resolveTranslationFeatureAvailability(
      'simultaneous',
      { selfLanguage: 'ja', otherLanguage: 'en' },
      {
        hasPairCapability: false,
        path: 'local',
        localPairReadiness: 'unsupported',
        hasCredential: false,
        quotaState: { kind: 'unknown' },
        ninjaMic: { device: 'ready', selfTest: 'ok' },
        whisperModel: 'ready',
        preferencesReadable: true
      }
    )
    pipeline.pushAudio(new Int16Array(800).buffer as ArrayBuffer)
    expect(guarded).toMatchObject({ available: false, reason: 'pair_unavailable' })
    expect(pipeline.getStatus()).toMatchObject({ listening: true, sttReady: before.sttReady })
    expect(pipeline.listenFlow().remote.ingestFrames).toBe(1)

    const source = readCompositionRoot()
    const cloudStop = source.slice(
      source.indexOf('onCloudLaneStopped:'),
      source.indexOf('onCloudAttemptReady:')
    )
    expect(cloudStop).not.toContain('listen.stop')
    expect(cloudStop).toContain('speak.stopLive')
    expect(cloudStop).toContain('speak.cancel')
    expect(listenSessions[0]?.close).not.toHaveBeenCalled()
  })
})

describe('LF-14 capture permission/tap readiness/rollback', () => {
  it('permission拒否はtapを起動せずStart失敗、再試行可能', async () => {
    const startTap = vi.fn()
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(false),
      startTap,
      timeoutMs: 10_000
    })
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: false, reason: 'permission_denied' })
    expect(startTap).not.toHaveBeenCalled()
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: false, reason: 'permission_denied' })
  })

  it('tap ready timeoutは10秒でpartial helperをstopし、次のStartで再試行できる', async () => {
    const stop = vi.fn()
    const startTap = vi.fn()
      .mockReturnValueOnce({ ready: new Promise<boolean>(() => {}), stop })
      .mockReturnValueOnce({ ready: Promise.resolve(true), stop: vi.fn() })
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap,
      timeoutMs: 10_000
    })
    const pending = lifecycle.start()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'tap_ready_timeout' })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(lifecycle.active()).toBe(false)
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: true, changed: true })
    expect(startTap).toHaveBeenCalledTimes(2)
  })

  it('tap start同期throwはhandle未取得でactive=falseを保ち、次回再試行できる', async () => {
    const startTap = vi.fn()
      .mockImplementationOnce(() => { throw new Error('spawn failed') })
      .mockReturnValueOnce({ ready: Promise.resolve(true), stop: vi.fn() })
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap,
      timeoutMs: 10_000
    })
    await expect(lifecycle.start()).resolves.toMatchObject({
      ok: false,
      reason: 'tap_start_failed'
    })
    expect(lifecycle.active()).toBe(false)
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: true, changed: true })
  })

  it('tap ready promiseのrejectもpartial helperをstopし、再試行可能にする', async () => {
    const stop = vi.fn()
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap: vi.fn().mockReturnValue({
        ready: Promise.reject(new Error('helper exited before ready')),
        stop
      }),
      timeoutMs: 10_000
    })
    await expect(lifecycle.start()).resolves.toMatchObject({
      ok: false,
      reason: 'tap_start_failed'
    })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(lifecycle.active()).toBe(false)
  })

  it('並行start/restartはstale helperをready判定前にkillし、最新edgeだけtrueを返す', async () => {
    const ready: Array<(value: boolean) => void> = []
    const stops = [vi.fn(), vi.fn()]
    let started = 0
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap: vi.fn().mockImplementation(() => {
        const index = started++
        return {
          ready: new Promise<boolean>((resolve) => ready.push(resolve)),
          stop: stops[index]
        }
      }),
      timeoutMs: 10_000
    })

    const oldStart = lifecycle.start()
    await Promise.resolve()
    const replacement = lifecycle.restart()
    await Promise.resolve()
    expect(stops[0]).toHaveBeenCalledTimes(1)
    ready[0](true)
    ready[1](true)
    await expect(oldStart).resolves.toMatchObject({ ok: false, reason: 'stale' })
    await expect(replacement).resolves.toMatchObject({ ok: true })
    expect(lifecycle.active()).toBe(true)
  })

  it('active中の再Startはno-opでhelperを増やさない', async () => {
    const startTap = vi.fn().mockReturnValue({ ready: Promise.resolve(true), stop: vi.fn() })
    const lifecycle = new CaptureTapLifecycle({
      ensurePermission: vi.fn().mockResolvedValue(true),
      startTap,
      timeoutMs: 10_000
    })
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: true, changed: true })
    await expect(lifecycle.start()).resolves.toMatchObject({ ok: true, changed: false })
    expect(startTap).toHaveBeenCalledTimes(1)
  })
})

describe('Start IPCは翻訳・言語・課金gateから独立する', () => {
  it('LISTEN_STARTは引数なしで、旧translation gatesとpurchase recovery直呼びを持たない', () => {
    const source = readCompositionRoot()
    const startHandler = source.slice(
      source.indexOf('const startListening'),
      source.indexOf('export async function setRecording')
    )
    expect(startHandler).not.toContain('expectedSnapshotRevision')
    expect(startHandler).not.toContain('languageBootstrap.controller.canStart')
    expect(startHandler).not.toContain('selectRuntimeCapability')
    expect(startHandler).not.toContain('authorizeCloudAttempt')
    expect(startHandler).not.toContain('recoverPurchaseSingleFlight')
    expect(startHandler).toContain('startRecordingCore(input')
    expect(source).toContain("import { startRecordingCore } from '../audio/startRecordingCore'")
  })

  it('renderer/preloadのLISTEN_STARTも引数なし', () => {
    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    const app = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')
    expect(preload).toContain('listenStart: () =>')
    expect(preload).toContain('ipcRenderer.invoke(IPC.R2M.LISTEN_START)')
    expect(app).toContain('window.cockpit?.listenStart()')
    expect(app).not.toContain('expectedSnapshotRevision')
  })

  it('A-12/A-16: production IPCとSpeakが同じMeetingRuntimeCoordinatorへ到達する', () => {
    const source = readCompositionRoot()
    expect(source).toContain('const meetingRuntime = new MeetingRuntimeCoordinator(runtimeEpochs)')
    expect(source).toContain('meetingRuntime.start(async ({ activate, canCommit, stop }) => {')
    expect(source).toContain('return await startRecordingCore(input, {')
    expect(source).toContain('speak.admitConsecutiveUtterance = admitConsecutiveUtterance')
    expect(source).toContain('admitSpeechUtterance(meetingRuntime, id)')
    // Execution/Stop ownership is exercised by speakAdmission.test.ts, including
    // the prohibition on falling back to standalone while meeting cleanup remains.
    const admission = readFileSync(join(process.cwd(), 'src/main/speak/utteranceAdmission.ts'), 'utf8')
    expect(admission).toContain('runtime.admitUtterance(id)')
    expect(source).toContain('await meetingRuntime.reset(async (canCommit) => {')
    expect(source).toContain('if (canCommit()) await listen.resetThread(stamp, canCommit)')
  })

})
