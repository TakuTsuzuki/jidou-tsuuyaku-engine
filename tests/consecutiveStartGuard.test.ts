/**
 * S4-7 / AP-128: 逐次通訳の開始は「収録を始める」か「理由つきで断る」のどちらかで必ず終わる。
 *
 * 実地(2026-09-27, owner 端末): 自分=相手=日本語のまま Fn 2回タップ → 開始ゲートが same_language_pair で断るのに、
 * 結果は理由のない `failed` だけで、発話アシストは「通訳できませんでした。もう一度お話しください」と出し続けた。
 * ここでは main の状態機械が (1) 断った理由を結果に載せる (2) 押した直後から準備中を公開する
 * (3) 収録後の失敗とは区別する (4) 古い拒否表示を副作用なしで消せる、を固定する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  probeAppleSpeechReadiness: vi.fn(async () => 'installed'),
  AppleSpeechStt: (await import('./helpers/localWhisperMock')).AppleSpeechStt
}))
vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/translate/appleMt', async () => ({
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
vi.mock('../experimental/whisper/localWhisper', () => import('./helpers/localWhisperMock'))
vi.mock('../src/main/pipeline/tts', () => import('./helpers/ttsMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/speak/voiceAgent', () => import('./helpers/voiceAgentMock'))

import { IPC } from '@shared/ipc'
import type { SpeakState } from '@shared/types'
import type { ConsecutiveReadiness } from '../src/main/speak'
import { resetAudioSetupMock } from './helpers/audioSetupMock'
import { getLlm, resetLlmMock } from './helpers/llmMock'
import { resetRealtimeMock } from './helpers/realtimeMock'
import { resetRouteMock, routeOff, routeOn } from './helpers/routeMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetLocalWhisperMock, sttSessions } from './helpers/localWhisperMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { resetTtsMock } from './helpers/ttsMock'
import { resetVoiceAgentMock } from './helpers/voiceAgentMock'
import { cleanupSpeakControllers, makeSpeakController } from './helpers/speakController'

const SAME_LANGUAGE: ConsecutiveReadiness = {
  ready: false,
  guard: { available: false, reason: 'same_language_pair', action: 'select_other_language' }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

/** renderer へ公開された SPEAK_STATE の列(送った順) */
const published = (send: ReturnType<typeof vi.fn>): SpeakState[] =>
  send.mock.calls.filter(([channel]) => channel === IPC.M2R.SPEAK_STATE).map(([, state]) => state as SpeakState)

beforeEach(() => {
  resetAudioSetupMock()
  resetRouteMock()
  resetLlmMock(null)
  resetRealtimeMock()
  resetTranslatorMock()
  resetLocalWhisperMock()
  resetTtsMock()
  resetSettingsMock()
  resetVoiceAgentMock()
})

afterEach(() => {
  cleanupSpeakControllers()
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('S4-7 開始ゲートの拒否は理由つきの not_started で返る', () => {
  it('同じ言語ペアで押すと、収録も入力切替もせず、理由と直し方を結果に載せる', async () => {
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => SAME_LANGUAGE
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toEqual({
      phase: 'idle',
      terminal: { kind: 'not_started', guard: { available: false, reason: 'same_language_pair', action: 'select_other_language' } }
    }))
    expect(sttSessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
  })

  it('押した直後に準備中を公開し、拒否の公開では準備中を残さない', async () => {
    const readiness = deferred<ConsecutiveReadiness>()
    const { controller, send } = makeSpeakController()
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onHotkeyTap()
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    expect(published(send).at(-1)).toEqual({ phase: 'idle', preparing: true })
    readiness.resolve(SAME_LANGUAGE)
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({ terminal: { kind: 'not_started' } }))
    // 拒否の公開に preparing を混ぜない(混ぜると「準備しています」が理由を隠す)
    const last = published(send).at(-1)
    expect(last).toMatchObject({ phase: 'idle', terminal: { kind: 'not_started' } })
    expect(last).not.toHaveProperty('preparing')
    expect(controller.getState()).not.toHaveProperty('preparing')
  })

  it('準備が通れば収録へ進み、準備中の表示は消える(再押下はできる)', async () => {
    const readiness = deferred<ConsecutiveReadiness>()
    const { controller, send } = makeSpeakController()
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onHotkeyTap()
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    readiness.resolve({ ready: true })
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    expect(published(send).at(-1)).toEqual({ phase: 'recording', partial: '' })
    controller.cancel()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
  })

  it('準備中の取消は取消の結果だけを 1 回公開する(古い結果を一瞬も見せない)', async () => {
    const readiness = deferred<ConsecutiveReadiness>()
    const { controller, send } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => SAME_LANGUAGE
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({ terminal: { kind: 'not_started' } }))
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onHotkeyTap()
    // 新しい押下は前回の結果を置き換える(準備中だけを出す)
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    const before = published(send).length
    controller.cancel()
    expect(published(send).slice(before)).toEqual([{ phase: 'idle', terminal: { kind: 'cancelled' } }])
    readiness.resolve({ ready: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    expect(sttSessions).toHaveLength(0)
  })

  it('準備中表示は長押しの状態を壊さない: 準備中に離すと取り消し、マイクを開かない', async () => {
    const readiness = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onPointerHoldStart()
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    controller.onPointerHoldEnd()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    readiness.resolve({ ready: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(sttSessions).toHaveLength(0)
    expect(routeOn).not.toHaveBeenCalled()
  })

  it('収録を始めた後の失敗は failed のまま(「もう一度お話しください」はこちらだけ)', async () => {
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => ({ ready: true })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    sttSessions[0].fail(new Error('recognizer crashed'))
    await vi.waitFor(() => expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'failed' } }))
  })
})

describe('S4-7 古い拒否表示は理由の前提が変われば消える(状態機械の副作用なし)', () => {
  it('not_started だけを消し、経路の復元もしない', async () => {
    const { controller, send } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => SAME_LANGUAGE
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({ terminal: { kind: 'not_started' } }))
    routeOff.mockClear()
    controller.dismissStartRefusal()
    expect(controller.getState()).toEqual({ phase: 'idle' })
    expect(published(send).at(-1)).toEqual({ phase: 'idle' })
    expect(routeOff).not.toHaveBeenCalled()
  })

  it('取消・収録後の失敗・準備中の新しい押下は消さない', async () => {
    const { controller } = makeSpeakController()
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    controller.cancel()
    controller.dismissStartRefusal()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })

    const readiness = deferred<ConsecutiveReadiness>()
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onPointerHoldStart()
    controller.dismissStartRefusal()
    // 長押しの準備は生きたまま: 離せば取り消せる
    expect(controller.getState()).toMatchObject({ phase: 'idle', preparing: true })
    controller.onPointerHoldEnd()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    readiness.resolve({ ready: true })
  })
})

describe('S4-7 独立レビューの指摘(2026-09-27): 理由を落とさず、古い結果を今回の結果に見せず、準備を必ず終わらせる', () => {
  it('長押しを準備中に離して取り消しても、後から届いた拒否理由を出す(遅い診断の理由が永遠に見えない事故を防ぐ)', async () => {
    const readiness = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = () => readiness.promise
    controller.onPointerHoldStart()
    controller.onPointerHoldEnd()
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    readiness.resolve({ ready: false, guard: { available: false, reason: 'ninjamic_unavailable', action: 'rerun_ninjamic_diagnostics' } })
    await vi.waitFor(() => expect(controller.getState()).toEqual({
      phase: 'idle',
      terminal: { kind: 'not_started', guard: { available: false, reason: 'ninjamic_unavailable', action: 'rerun_ninjamic_diagnostics' } }
    }))
    expect(sttSessions).toHaveLength(0)
  })

  it('取り消した開始の遅い拒否は、その後の新しい押下の結果を上書きしない', async () => {
    const old = deferred<ConsecutiveReadiness>()
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = () => old.promise
    controller.onHotkeyTap()
    controller.cancel()
    controller.beforeConsecutiveStart = async () => ({ ready: true })
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.phaseNow()).toBe('recording'))
    old.resolve(SAME_LANGUAGE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(controller.phaseNow()).toBe('recording')
  })

  it('新しい押下が別の操作で黙って打ち切られても、前回の拒否理由を再表示しない', async () => {
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => SAME_LANGUAGE
    controller.onHotkeyTap()
    await vi.waitFor(() => expect(controller.getState()).toMatchObject({ terminal: { kind: 'not_started' } }))
    const pending = deferred<ConsecutiveReadiness>()
    controller.beforeConsecutiveStart = () => pending.promise
    controller.onHotkeyTap()
    // 手入力の発話が開始を引き継ぐ(録音の準備は結果なしで打ち切られる)
    void controller.commitText('')
    expect(controller.getState()).toEqual({ phase: 'idle' })
    pending.resolve({ ready: true })
  })

  it('N2(監査 2026-09-29): 開始ゲートが返らないまま15秒の期限が切れても、押し直せば準備中へ入り、ゲートを測り直す', async () => {
    vi.useFakeTimers()
    const gate = vi.fn(() => new Promise<ConsecutiveReadiness>(() => undefined))
    const { controller } = makeSpeakController()
    controller.beforeConsecutiveStart = gate
    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'not_started' } })

    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    expect(gate).toHaveBeenCalledTimes(2)
  })

  it('ゲートを通った後の準備が終わらなくても、期限で理由つきの開始失敗に閉じ、入力を実マイクへ戻す', async () => {
    vi.useFakeTimers()
    getLlm.mockImplementation(() => new Promise(() => undefined))
    const { controller, onMessage } = makeSpeakController()
    controller.beforeConsecutiveStart = async () => ({ ready: true })
    controller.onHotkeyTap()
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.getState()).toEqual({ phase: 'idle', preparing: true })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(controller.getState()).toEqual({ phase: 'idle', terminal: { kind: 'not_started' } })
    expect(onMessage).toHaveBeenCalledWith(expect.stringContaining('時間内に終わりませんでした'))
    expect(routeOff).toHaveBeenCalled()
    expect(sttSessions).toHaveLength(0)
  })
})
