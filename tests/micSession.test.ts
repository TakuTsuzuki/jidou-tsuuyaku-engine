import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MicSessionController,
  type MicDeviceSnapshot,
  type MicFeedHandlers
} from '../src/main/audio/micSession'
import type { AudioFrameTiming } from '../src/main/audio/frameTimeline'

/**
 * S33-4a: main所有のマイク取込セッション制御。
 * rendererのApp.tsxが持っていたマイク開閉制御(S7-4ダッキング/S7-7既定入力追従/
 * S7-16再試行/S7-18死亡フェイルオーバー)の移設先。
 * 区間判定はmicRouting.myMicCaptureActive(純関数)に従う。
 */

const DEVICES: MicDeviceSnapshot = {
  devices: [
    { uid: 'uid-ninja', name: 'NinjaMic 16ch', inputs: 16 },
    { uid: 'uid-mic', name: 'MacBook Proのマイク', inputs: 1 },
    { uid: 'uid-shokz', name: 'OpenComm2 by Shokz_II', inputs: 1 }
  ],
  defaultInput: 'uid-shokz'
}

interface Harness {
  controller: MicSessionController
  feed: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }
  handlers: () => MicFeedHandlers
  snapshot: MicDeviceSnapshot
  setSnapshot(s: MicDeviceSnapshot): void
  onFrame: ReturnType<typeof vi.fn>
  onActiveMic: ReturnType<typeof vi.fn>
  onMessage: ReturnType<typeof vi.fn>
  deviceStatus: ReturnType<typeof vi.fn>
}

function makeHarness(
  options: {
    e2eMicLabel?: string | null
    voiceProcessing?: boolean
    micAuthStatus?: () => string
    onCaptureBlocked?: (info: { status: string; device: string }) => void
    stopDeviceStatus?: () => void
  } = {},
  snapshot: MicDeviceSnapshot = DEVICES
): Harness {
  let handlers: MicFeedHandlers | null = null
  const feed = { start: vi.fn(), stop: vi.fn() }
  const state = { snapshot }
  const onFrame = vi.fn()
  const onActiveMic = vi.fn()
  const onMessage = vi.fn()
  const deviceStatus = vi.fn(() => Promise.resolve(state.snapshot))
  const controller = new MicSessionController({
    createFeed: (h) => {
      handlers = h
      return feed
    },
    deviceStatus,
    virtualMicCandidates: ['NinjaMic 16ch', 'BlackHole 16ch'],
    onFrame,
    onActiveMic,
    onMessage,
    watchIntervalMs: 2_000,
    restartDelayMs: 1_000,
    ...options
  })
  return {
    controller,
    feed,
    handlers: () => {
      if (!handlers) throw new Error('feed not created yet')
      return handlers
    },
    snapshot: state.snapshot,
    setSnapshot: (s) => {
      state.snapshot = s
    },
    onFrame,
    onActiveMic,
    onMessage,
    deviceStatus
  }
}

const flush = (): Promise<void> => vi.advanceTimersByTimeAsync(0) as unknown as Promise<void>

const silentFrame = (): ArrayBuffer => new Int16Array(2_400).buffer as ArrayBuffer
const voicedFrame = (): ArrayBuffer => {
  const pcm = new Int16Array(2_400)
  pcm.fill(3_000)
  return pcm.buffer as ArrayBuffer
}
const firstTiming: AudioFrameTiming = {
  streamGeneration: 1, sequence: 0, audioTimeMs: 1_000, discontinuity: true
}

describe('S33-4a MicSessionController(取込区間の状態機械)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('S7-1: Listen開始(idle)でシステム既定入力と同一機の取込を開始する', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenCalledWith('OpenComm2 by Shokz_II', false)
    expect(h.onActiveMic).toHaveBeenCalledWith('OpenComm2 by Shokz_II')
  })

  it('stops the status observer with capture and rejects a previous interval snapshot after restart', async () => {
    const stopDeviceStatus = vi.fn()
    const h = makeHarness({ stopDeviceStatus })
    h.controller.setListening(true)
    await flush()
    let oldSnapshot!: (value: MicDeviceSnapshot) => void
    h.deviceStatus.mockImplementationOnce(() => new Promise<MicDeviceSnapshot>((resolve) => { oldSnapshot = resolve }))
    await vi.advanceTimersByTimeAsync(2_000)
    h.controller.setListening(false)
    expect(stopDeviceStatus).toHaveBeenCalledTimes(1)
    h.setSnapshot({ ...DEVICES, defaultInput: 'uid-mic' })
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenLastCalledWith('MacBook Proのマイク', false)
    oldSnapshot(DEVICES)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(h.deviceStatus).toHaveBeenCalledTimes(4)
    h.controller.dispose()
    expect(stopDeviceStatus).toHaveBeenCalledTimes(2)
  })

  it('does not publish a status preparation failure from a stopped interval', async () => {
    const h = makeHarness()
    let reject!: (error: Error) => void
    h.deviceStatus.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    h.controller.setListening(true)
    h.controller.setListening(false)
    reject(new Error('audio status stopped'))
    await flush()
    expect(h.onMessage).not.toHaveBeenCalled()
  })

  it('continues polling when a feed restart overtakes an old snapshot request', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    let oldSnapshot!: (value: MicDeviceSnapshot) => void
    h.deviceStatus.mockImplementationOnce(() => new Promise<MicDeviceSnapshot>((resolve) => { oldSnapshot = resolve }))
    await vi.advanceTimersByTimeAsync(2_000)
    h.handlers().onExit({ reason: 'fixture exit', uptimeMs: 10_000 })
    h.setSnapshot({ ...DEVICES, defaultInput: 'uid-mic' })
    await vi.advanceTimersByTimeAsync(1_000)
    oldSnapshot(DEVICES)
    await flush()
    await vi.advanceTimersByTimeAsync(2_100)
    expect(h.feed.start).toHaveBeenLastCalledWith('MacBook Proのマイク', false)
    expect(h.deviceStatus).toHaveBeenCalledTimes(4)
  })

  it('Listen停止・非録音では取込を開始しない', async () => {
    const h = makeHarness()
    h.controller.setPhase('translating')
    h.controller.setPhase('idle')
    await flush()
    expect(h.feed.start).not.toHaveBeenCalled()
  })

  it('S7-4: translating/speakingへの遷移で取込を即停止し、idle復帰で再開する(ダッキング)', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1)

    h.controller.setPhase('translating')
    expect(h.feed.stop).toHaveBeenCalledTimes(1)
    expect(h.onActiveMic).toHaveBeenLastCalledWith(null)

    h.controller.setPhase('speaking')
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1) // 停止のまま

    h.controller.setPhase('idle')
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(2)
  })

  it('S7-4改: Listen停止中でもrecordingは取込する(単体PTT)。realMicLabelを優先解決する', async () => {
    const h = makeHarness()
    // 通訳区間: 既定入力は仮想マイクへ切替済み(realMicLabelが切替前の実マイク)
    h.setSnapshot({ ...DEVICES, defaultInput: 'uid-ninja' })
    h.controller.setRealMicLabel('MacBook Proのマイク')
    h.controller.setPhase('recording')
    await flush()
    expect(h.feed.start).toHaveBeenCalledWith('MacBook Proのマイク', false)
  })

  it('live中は専用VoiceAgentとの二重captureを避けて通常取込を開始しない', async () => {
    const h = makeHarness()
    h.controller.setPhase('live')
    await flush()
    expect(h.feed.start).not.toHaveBeenCalled()
  })

  it('Listen idleからliveへ入ると通常取込を先に停止する', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1)
    h.controller.setPhase('live')
    expect(h.feed.stop).toHaveBeenCalledTimes(1)
    expect(h.onActiveMic).toHaveBeenLastCalledWith(null)
  })

  it('セッション終了: Listen停止で取込を停止し、S7-18の除外リストもリセットする', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    h.controller.setListening(false)
    expect(h.feed.stop).toHaveBeenCalled()
    expect(h.onActiveMic).toHaveBeenLastCalledWith(null)
  })

  it('受信フレームはonFrameへそのまま流す', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    const frame = voicedFrame()
    h.handlers().onFrame(frame, firstTiming)
    expect(h.onFrame).toHaveBeenCalledWith(frame, firstTiming)
  })

  it('S7-7(v3): 既定入力の変更をデバイス監視で検知して取込を張り替える', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenLastCalledWith('OpenComm2 by Shokz_II', false)

    h.setSnapshot({ ...DEVICES, defaultInput: 'uid-mic' })
    await vi.advanceTimersByTimeAsync(2_100)
    expect(h.feed.start).toHaveBeenLastCalledWith('MacBook Proのマイク', false)
    expect(h.onActiveMic).toHaveBeenLastCalledWith('MacBook Proのマイク')
  })

  it('S7-16: 実マイクが見つからなくても監視周期で再試行し、現れたら開始する', async () => {
    const h = makeHarness({}, { devices: [], defaultInput: '' })
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).not.toHaveBeenCalled()
    expect(h.onMessage).toHaveBeenCalledTimes(1) // 通知は一度だけ(周期ごとに鳴らさない)

    await vi.advanceTimersByTimeAsync(2_100)
    expect(h.feed.start).not.toHaveBeenCalled()
    expect(h.onMessage).toHaveBeenCalledTimes(1)

    h.setSnapshot(DEVICES)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(h.feed.start).toHaveBeenCalledWith('OpenComm2 by Shokz_II', false)
  })

  it('S7-18: デジタル無音が10秒続いたデバイスを除外し、次の実マイクへ自動切替する', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    // 50msフレーム×200=10秒のデジタル無音
    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush()
    expect(h.feed.start).toHaveBeenLastCalledWith('MacBook Proのマイク', false)
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('無音'))).toBe(true)
  })

  it('S40-1: 全デバイスが無音でも窓ごとに張り替え続け、権限を疑う案内を出す', async () => {
    // 実地事故2026-08-20: 全候補が死亡登録された後は条件が偽になり、無音のまま
    // 通知も再試行もしない固着状態になった(15分間ゼロサンプル)
    const onCaptureBlocked = vi.fn()
    const h = makeHarness({ micAuthStatus: () => 'granted', onCaptureBlocked })
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming) // 1窓: 別マイクへ
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(2)
    expect(onCaptureBlocked).not.toHaveBeenCalled()

    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming) // 2窓: 全滅=アプリ側の疑い
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(3) // 固着せず張り替えは続く
    expect(onCaptureBlocked).toHaveBeenCalledWith({ status: 'granted', device: expect.any(String) })
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('マイク'))).toBe(true)

    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming) // 3窓目も再試行する
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(4)
  })

  it('S40-1: 権限が未許可なら状態を添えて案内する', async () => {
    const onCaptureBlocked = vi.fn()
    const h = makeHarness({ micAuthStatus: () => 'denied', onCaptureBlocked })
    h.controller.setListening(true)
    await flush()
    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush() // 張り替え待ち(running=falseの間のフレームは捨てられる)
    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush()
    expect(onCaptureBlocked).toHaveBeenCalledWith({ status: 'denied', device: expect.any(String) })
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('denied'))).toBe(true)
  })

  it('S40-1: 音が戻れば回復を通知し、除外を解く(許可後にアプリ再起動を要らなくする)', async () => {
    const h = makeHarness({ micAuthStatus: () => 'granted' })
    h.controller.setListening(true)
    await flush()
    for (let i = 0; i < 200; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush()
    h.handlers().onFrame(voicedFrame(), firstTiming)
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('回復'))).toBe(true)
  })

  it('S7-18: 有声フレームが混ざれば除外しない(黙っているだけでは切り替えない)', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    for (let i = 0; i < 190; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    h.handlers().onFrame(voicedFrame(), firstTiming)
    for (let i = 0; i < 190; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1)
  })

  it('S40-1: 再起動上限で止めても次の1分窓で自動再開する(片道切符にしない)', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    for (let i = 0; i < 7; i++) {
      h.handlers().onExit({ reason: 'exit code 1', uptimeMs: 30_000 })
      await vi.advanceTimersByTimeAsync(1_100)
    }
    const stoppedAt = h.feed.start.mock.calls.length
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('超えたため停止'))).toBe(true)

    await vi.advanceTimersByTimeAsync(61_000) // 1分窓が明ける
    expect(h.feed.start.mock.calls.length).toBeGreaterThan(stoppedAt)
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('再試行を再開'))).toBe(true)
  })

  it('V9: E2E上書き(JIDO_E2E_MIC)中は無音でも切り替えない(ループバックの無音は正当)', async () => {
    const h = makeHarness({ e2eMicLabel: 'NinjaMic 16ch' })
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenCalledWith('NinjaMic 16ch', false)
    for (let i = 0; i < 400; i++) h.handlers().onFrame(silentFrame(), firstTiming)
    await flush()
    expect(h.feed.start).toHaveBeenCalledTimes(1)
  })

  it('ヘルパー異常終了は1秒後にデバイス再解決つきで再起動する', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    h.setSnapshot({ ...DEVICES, defaultInput: 'uid-mic' })
    h.handlers().onExit({ reason: 'exit code 1', uptimeMs: 30_000 })
    await vi.advanceTimersByTimeAsync(1_100)
    expect(h.feed.start).toHaveBeenCalledTimes(2)
    expect(h.feed.start).toHaveBeenLastCalledWith('MacBook Proのマイク', false)
  })

  it('再起動が1分間に上限(6回)を超えたら停止して通知する(暴走ループ防止)', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    for (let i = 0; i < 7; i++) {
      h.handlers().onExit({ reason: 'exit code 1', uptimeMs: 30_000 })
      await vi.advanceTimersByTimeAsync(1_100)
    }
    // 初回起動1回+再起動6回で打ち切り
    expect(h.feed.start).toHaveBeenCalledTimes(7)
    expect(h.onMessage.mock.calls.some(([m]) => String(m).includes('6回'))).toBe(true)
  })

  it('S28-1: VPIO指定で起動2秒以内に死んだらraw取込へ縮退して再起動する', async () => {
    const h = makeHarness({ voiceProcessing: true })
    h.controller.setListening(true)
    await flush()
    expect(h.feed.start).toHaveBeenLastCalledWith('OpenComm2 by Shokz_II', true)
    h.handlers().onExit({ reason: 'exit code 1', uptimeMs: 500 })
    await vi.advanceTimersByTimeAsync(1_100)
    expect(h.feed.start).toHaveBeenLastCalledWith('OpenComm2 by Shokz_II', false)
    expect(h.onMessage).toHaveBeenCalledWith(
      expect.stringContaining('system-audio参照AECを継続')
    )
  })

  it('dispose()は取込と監視タイマーを畳む(will-quit)', async () => {
    const h = makeHarness()
    h.controller.setListening(true)
    await flush()
    h.controller.dispose()
    expect(h.feed.stop).toHaveBeenCalled()
    const calls = h.deviceStatus.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.deviceStatus.mock.calls.length).toBe(calls) // 監視が止まっている
  })

  it('停止指示(desired=false)が在庫中の解決より優先される(S7-9の世代ガード相当)', async () => {
    const h = makeHarness()
    h.controller.setListening(true) // deviceStatus解決前に…
    h.controller.setListening(false) // …停止指示
    await flush()
    expect(h.feed.start).not.toHaveBeenCalled()
  })
})
