import { localProcessing } from '../src/shared/processingState'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { SELECTABLE_LANGUAGE_IDS } from '@shared/coreLanguages'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import type { AppStatus, ListenOptions, TranscriptSegment } from '../src/shared/types'
import {
  DEBUG_SERVER_HOST,
  DEBUG_SERVER_PORT,
  dispatchDebugRequest,
  startDebugServer
} from '../src/main/debugServer'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'

const initialStatus: AppStatus = {
  processingState: localProcessing({ kind: 'checking' }),
  listening: false,
  sttEngine: '-',
  sttReady: false,
  translatorReady: false
}

function fixtures(): {
  listen: {
    getStatus: () => AppStatus
    getLangs: () => ListenOptions
    getStore: () => ContextStore
    start: ReturnType<typeof vi.fn<() => Promise<AppStatus>>>
    stop: ReturnType<typeof vi.fn<() => Promise<AppStatus>>>
    pushAudio: Mock
    pushMyRawAudio: Mock
    pushMyAudio: Mock
    listenFlow: () => {
      remote: { ingestFrames: number; journalDropped: number; sttConsumed: number; finalsEmitted: number }
      me: { ingestFrames: number; journalDropped: number; sttConsumed: number; finalsEmitted: number }
    }
  }
  speak: {
    phaseNow: () => 'idle' | 'recording' | 'translating' | 'speaking' | 'live'
    rtAudioBytes: number
    ttsAudioBytes: number
    flowCounters: () => {
      micFramesIn: number
      gateFramesOut: number
      rtAudioBytes: number
      playerChunksOut: number
      playedFrames: number
      underruns: number
      rebuffers: number
    }
    pushAudio: Mock
    onHotkeyTap: Mock
    startLive: Mock
    stopLive: Mock
    liveEngineNow: () => 'simul' | 'realtime'
    debugTexts: () => { source: string; spoken: string }
    debugForcePhase: Mock
  }
} {
  const segment: TranscriptSegment = {
    id: 'u0',
    speaker: 'S1',
    lang: 'en',
    text: 'budget',
    translations: { ja: '予算' },
    isFinal: true,
    startMs: 0,
    endMs: 1000
  }
  return {
    listen: {
      getStatus: () => initialStatus,
      getLangs: () => ({ meetingLang: 'auto', myLang: 'ja' }),
      getStore: () => {
        const store = new ContextStore()
        store.addSegment(segment)
        return store
      },
      start: vi.fn(async () => ({ ...initialStatus, listening: true })),
      stop: vi.fn(async () => initialStatus),
      pushAudio: vi.fn(),
      pushMyRawAudio: vi.fn(),
      pushMyAudio: vi.fn(),
      // S14-5: ch別流量カウンタ
      listenFlow: () => ({
        remote: { ingestFrames: 100, journalDropped: 0, sttConsumed: 100, finalsEmitted: 2 },
        me: { ingestFrames: 50, journalDropped: 0, sttConsumed: 50, finalsEmitted: 1 }
      })
    },
    speak: {
      phaseNow: () => 'idle',
      rtAudioBytes: 321,
      ttsAudioBytes: 654,
      flowCounters: () => ({
        micFramesIn: 10,
        gateFramesOut: 10,
        rtAudioBytes: 321,
        playerChunksOut: 3,
        playedFrames: 3,
        underruns: 0,
        rebuffers: 0
      }),
      pushAudio: vi.fn(),
      onHotkeyTap: vi.fn(),
      startLive: vi.fn(async () => undefined),
      stopLive: vi.fn(),
      liveEngineNow: () => 'realtime' as const,
      debugTexts: () => ({ source: '', spoken: '' }),
      debugForcePhase: vi.fn()
    }
  }
}

afterEach(() => {
  delete process.env.JIDO_E2E
  delete process.env.JIDO_DEBUG
})

// S9-2/S9-3/S9-5はE2Eモードの操作系ルートを検証する(S9-6の読み取り専用モードとは別)
beforeEach(() => {
  process.env.JIDO_E2E = '1'
})

describe('S9 E2Eセルフチェック境界', () => {
  it.each(SELECTABLE_LANGUAGE_IDS.map(toWireV1))('選択可能言語 %sを両レーンの実測へ渡せる', async language => {
    const { listen, speak } = fixtures()
    await dispatchDebugRequest('POST', new URL('/listen-start', 'http://127.0.0.1'),
      Buffer.from(JSON.stringify({meetingLang:language,myLang:language})),listen,speak,0)
    expect(listen.start).toHaveBeenCalledWith({meetingLang:language,myLang:language})
  })

  it('S4-7(監査 2026-09-29): E2E の言語の組は、開始の前に本番と同じ言語設定(set_pair)へ反映する', async () => {
    // 逐次通訳の開始ゲートは保存された言語設定から判定する。旧 /listen-start は認識の言語だけを設定し、
    // まっさらな設定の E2E では相手言語が未選択のまま断られていた(V3 が3組とも「録音へ入らない」)
    const { listen, speak } = fixtures()
    const order: string[] = []
    listen.start.mockImplementation(async () => { order.push('start'); return initialStatus })
    const setLanguagePair = vi.fn(async (pair: { myLang: string; meetingLang: string }) => {
      order.push(`pair:${pair.myLang}/${pair.meetingLang}`)
      return true
    })
    await dispatchDebugRequest('POST', new URL('/listen-start', 'http://127.0.0.1'),
      Buffer.from(JSON.stringify({ meetingLang: 'en', myLang: 'ja' })), listen, speak, 0, true, undefined, setLanguagePair)
    expect(order).toEqual(['pair:ja/en', 'start'])
  })

  it('S4-7(監査 2026-09-29): 言語の組を保存できなければ、別の組のまま開始しない', async () => {
    const { listen, speak } = fixtures()
    const result = await dispatchDebugRequest('POST', new URL('/listen-start', 'http://127.0.0.1'),
      Buffer.from(JSON.stringify({ meetingLang: 'en', myLang: 'ja' })), listen, speak, 0, true, undefined, async () => false)
    expect(result.status).toBe(409)
    expect(listen.start).not.toHaveBeenCalled()
  })

  it('S9-2b: E2E の会議開始・Boost・同時通訳は、画面と同じ入口(IPC と同じ関数)を通す', async () => {
    // S61 以降、起動時の実効モードは常に端末内で、Boost は会議ごとに画面から入れる。旧 /listen-start・/speak/live は
    // listen.start / speak.startLive を直に呼ぶため Boost 調停へ会議開始が届かず、同時通訳の E2E は必ず「開始できない」で落ちた
    const { listen, speak } = fixtures()
    const order: string[] = []
    const ui = {
      startMeeting: vi.fn(async () => { order.push('start') }),
      stopMeeting: vi.fn(async () => { order.push('stop') }),
      setProcessingMode: vi.fn(async (mode: string) => { order.push(`mode:${mode}`) }),
      setSimultaneous: vi.fn(async (on: boolean) => { order.push(`simul:${on}`) })
    }
    const call = (path: string, body?: unknown) => dispatchDebugRequest('POST', new URL(path, 'http://127.0.0.1'),
      body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body)), listen, speak, 0, true, undefined, undefined, ui)
    for (const [path, body] of [['/ui/meeting-start'], ['/ui/processing-mode', { mode: 'cloud' }],
      ['/ui/simultaneous', { on: true }], ['/ui/simultaneous', { on: false }], ['/ui/meeting-stop']] as const) {
      expect((await call(path, body)).status).toBe(200)
    }
    expect(order).toEqual(['start', 'mode:cloud', 'simul:true', 'simul:false', 'stop'])
    expect(listen.start).not.toHaveBeenCalled()
    expect(speak.startLive).not.toHaveBeenCalled()
  })

  it('S9-2b: 画面の入口が断ったら理由つきの409を返し、入ったことにしない', async () => {
    const { listen, speak } = fixtures()
    const refuse = async () => { throw new Error('boost_configure_provider_required') }
    const ui = { startMeeting: refuse, stopMeeting: refuse, setProcessingMode: refuse, setSimultaneous: refuse }
    const result = await dispatchDebugRequest('POST', new URL('/ui/processing-mode', 'http://127.0.0.1'),
      Buffer.from(JSON.stringify({ mode: 'cloud' })), listen, speak, 0, true, undefined, undefined, ui)
    expect(result).toEqual({ status: 409, body: { error: 'boost_configure_provider_required' } })
    await expect(dispatchDebugRequest('POST', new URL('/ui/processing-mode', 'http://127.0.0.1'),
      Buffer.from(JSON.stringify({ mode: 'boost' })), listen, speak, 0, true, undefined, undefined, ui))
      .rejects.toMatchObject({ status: 400 })
  })

  it('S9-1: JIDO_E2E=1 以外ではサーバを起動しない', async () => {
    delete process.env.JIDO_E2E
    delete process.env.JIDO_DEBUG
    const { listen, speak } = fixtures()
    expect([DEBUG_SERVER_HOST, DEBUG_SERVER_PORT]).toEqual(['127.0.0.1', 8299])
    await expect(startDebugServer(listen, speak, { port: 0 })).resolves.toBeNull()
  })

  it('S9-2: 状態参照とListen/Speakの直接操作を提供する', async () => {
    const { listen, speak } = fixtures()
    const call = (method: string, path: string, body = Buffer.alloc(0)) =>
      dispatchDebugRequest(method, new URL(path, 'http://127.0.0.1'), body, listen, speak, 0)

    const state = await call('GET', '/state')
    expect(state.body).toEqual({
      status: initialStatus,
      speak: 'idle',
      speakPhase: 'idle',
      rtAudioBytes: 321,
      ttsAudioBytes: 654,
      liveEngine: 'realtime',
      speakText: { source: '', spoken: '' },
      listenFlow: {
        remote: { ingestFrames: 100, journalDropped: 0, sttConsumed: 100, finalsEmitted: 2 },
        me: { ingestFrames: 50, journalDropped: 0, sttConsumed: 50, finalsEmitted: 1 }
      },
      acousticEcho: null,
      flow: {
        micFramesIn: 10,
        gateFramesOut: 10,
        rtAudioBytes: 321,
        playerChunksOut: 3,
        playedFrames: 3,
        underruns: 0,
        rebuffers: 0
      },
      segments: [expect.objectContaining({ id: 'u0' })]
    })

    await call('POST', '/listen-start', Buffer.from(JSON.stringify({ meetingLang: 'en' })))
    expect(listen.start).toHaveBeenCalledWith({ meetingLang: 'en', myLang: 'ja' })

    await call('POST', '/listen-stop')
    expect(listen.stop).toHaveBeenCalledOnce()

    await call('POST', '/speak/tap')
    expect(speak.onHotkeyTap).toHaveBeenCalledOnce()

    await call('POST', '/debug/force-phase', Buffer.from(JSON.stringify({ phase: 'speaking' })))
    expect(speak.debugForcePhase).toHaveBeenCalledWith('speaking')
  })

  it('S9-6: JIDO_DEBUGの/stateは本文を0件にして構造カウンタだけを返す', async () => {
    delete process.env.JIDO_E2E
    process.env.JIDO_DEBUG = '1'
    const { listen, speak } = fixtures()
    listen.getStatus = () => ({ ...initialStatus, message: '利用者の発話本文' })
    speak.debugTexts = () => ({ source: '未公開の原文', spoken: 'secret translation' })

    const result = await dispatchDebugRequest(
      'GET',
      new URL('http://127.0.0.1/state'),
      Buffer.alloc(0),
      listen,
      speak,
      0,
      false,
      () => ({
        remoteInput: 10,
        remoteActive: 7,
        micInput: 10,
        rawMicActive: 2,
        processed: 10,
        processedActive: 1,
        rawFallback: 0,
        lateOrInvalid: 0,
        referenceMatched: 10,
        referenceMissing: 0,
        timelineResets: 0,
        helperStarts: 1,
        remoteMeanRms: 800,
        rawMicMeanRms: 400,
        processedMeanRms: 80
      })
    )
    const encoded = JSON.stringify(result.body)

    expect(result.status).toBe(200)
    expect(encoded).not.toContain('利用者の発話本文')
    expect(encoded).not.toContain('未公開の原文')
    expect(encoded).not.toContain('secret translation')
    expect(encoded).not.toContain('budget')
    expect(encoded).not.toContain('予算')
    expect(result.body).toMatchObject({
      speakPhase: 'idle',
      segmentCount: 1,
      acceptedSegments: { remote: 1, me: 0 },
      flow: { micFramesIn: 10, gateFramesOut: 10 },
      listenFlow: { remote: { finalsEmitted: 2 }, me: { finalsEmitted: 1 } },
      acousticEcho: { processed: 10, rawFallback: 0, processedActive: 1 }
    })
  })

  it('S57: /stateは本文なしでAECの処理・fallback件数を返す', async () => {
    const { listen, speak } = fixtures()
    const result = await dispatchDebugRequest(
      'GET',
      new URL('http://127.0.0.1/state'),
      Buffer.alloc(0),
      listen,
      speak,
      0,
      true,
      () => ({
        remoteInput: 40,
        remoteActive: 30,
        micInput: 40,
        rawMicActive: 20,
        processed: 40,
        processedActive: 2,
        rawFallback: 0,
        lateOrInvalid: 0,
        referenceMatched: 40,
        referenceMissing: 0,
        timelineResets: 0,
        helperStarts: 1,
        remoteMeanRms: 640,
        rawMicMeanRms: 480,
        processedMeanRms: 50
      })
    )

    expect(result.body).toMatchObject({
      acousticEcho: {
        remoteInput: 40,
        remoteActive: 30,
        micInput: 40,
        rawMicActive: 20,
        processed: 40,
        processedActive: 2,
        rawFallback: 0,
        lateOrInvalid: 0,
        remoteMeanRms: 640,
        rawMicMeanRms: 480,
        processedMeanRms: 50
      }
    })
  })


  it('S9-5: live通訳を開始・停止し状態判定用カウンタを返す', async () => {
    const { listen, speak } = fixtures()
    const call = (on: unknown) =>
      dispatchDebugRequest(
        'POST',
        new URL('http://127.0.0.1/speak/live'),
        Buffer.from(JSON.stringify({ on })),
        listen,
        speak,
        0
      )

    await expect(call(true)).resolves.toEqual({
      status: 200,
      body: { ok: true, on: true, engine: 'realtime' }
    })
    expect(speak.startLive).toHaveBeenCalledOnce()

    await expect(call(false)).resolves.toEqual({
      status: 200,
      body: { ok: true, on: false, engine: 'realtime' }
    })
    expect(speak.stopLive).toHaveBeenCalledOnce()

    await expect(call('yes')).rejects.toThrow('on must be boolean')
  })

  it('S36-2: 注入文脈の実物と推定トークン数を参照できる', async () => {
    const { listen, speak } = fixtures()
    const result = await dispatchDebugRequest(
      'GET',
      new URL('http://127.0.0.1/context'),
      Buffer.alloc(0),
      listen,
      speak,
      0
    )

    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      estTokens: expect.any(Number),
      context: expect.any(String),
      meetingState: null
    })
  })

  // AP-91: 無音の長さはApple SpeechAnalyzerの終端判定に足りる必要がある(実測: 1〜5秒では
  // 確定せず、10秒で確定)。1秒へ戻すとV2/V5/V11が再び「確定が出ない」で赤になる。
  it('S9-3: PCMを1600バイトずつ注入しfinalize時は10秒の無音を追加する', async () => {
    const { listen, speak } = fixtures()
    const pcm = Buffer.alloc(3201, 7)

    await dispatchDebugRequest('POST', new URL('http://127.0.0.1/inject/meeting?finalize=1'), pcm, listen, speak, 0)
    expect(listen.pushAudio.mock.calls.map(([frame]) => frame.byteLength)).toEqual([
      1600,
      1600,
      1,
      ...Array(200).fill(1600)
    ])

    await dispatchDebugRequest('POST', new URL('http://127.0.0.1/inject/mic'), pcm.subarray(0, 1600), listen, speak, 0)
    expect(speak.pushAudio).toHaveBeenCalledOnce()
    expect(listen.pushMyAudio).toHaveBeenCalledOnce()
    expect(Buffer.from(speak.pushAudio.mock.calls[0][0].speakInput16)).toEqual(pcm.subarray(0, 1600))
    expect(Buffer.from(listen.pushMyAudio.mock.calls[0][0])).toEqual(pcm.subarray(0, 1600))
  })
})
