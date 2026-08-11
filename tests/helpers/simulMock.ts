import { vi } from 'vitest'
import type { Lang } from '@shared/types'

/**
 * src/main/pipeline/simul のモック。
 * `vi.mock('../src/main/pipeline/simul', () => import('./helpers/simulMock'))`
 *
 * realtimeMockと同じ流儀: 生成されたセッションインスタンス(simulSessions)経由で
 * イベント発火・状態検証を行う。
 */
export type SimulTestEvent =
  | { kind: 'audio'; pcm: Buffer }
  | { kind: 'inputTranscript'; delta: string }
  | { kind: 'outputTranscript'; delta: string }
  | { kind: 'error'; message: string; fatal: boolean }

export const simulSessions: MockSimulSession[] = []
export const createLiveInterpreterSpy = vi.fn()

export class MockSimulSession {
  readonly sentAudio: ArrayBuffer[] = []
  readonly contextUpdates: string[] = []
  targetLang: Lang
  closed = false

  constructor(
    readonly kind: string,
    opts: { targetLang: Lang; context: string },
    private cb: { onEvent: (ev: SimulTestEvent) => void }
  ) {
    this.targetLang = opts.targetLang
    simulSessions.push(this)
  }

  emit(ev: SimulTestEvent): void {
    this.cb.onEvent(ev)
  }

  sendAudio(frame: ArrayBuffer): void {
    this.sentAudio.push(frame)
  }

  setTargetLang(lang: Lang): void {
    this.targetLang = lang
  }

  updateContext(context: string): void {
    this.contextUpdates.push(context)
  }

  close(): void {
    this.closed = true
  }
}

/** 本物と同じシグネチャ(S16) */
export function resolveLiveEngine(
  pref: 'auto' | 'simul' | 'realtime',
  avail: { hasOpenAiKey: boolean; hasLlm: boolean; localMode: boolean }
): 'simul' | 'realtime' {
  if (avail.localMode) return 'simul'
  if (pref !== 'auto') return pref
  return avail.hasOpenAiKey ? 'realtime' : 'simul'
}

export function createLiveInterpreter(
  kind: 'simul' | 'realtime',
  deps: unknown,
  opts: { targetLang: Lang; context: string },
  cb: { onEvent: (ev: SimulTestEvent) => void }
): MockSimulSession {
  createLiveInterpreterSpy(kind, deps, opts)
  return new MockSimulSession(kind, opts, cb)
}

export function resetSimulMock(): void {
  simulSessions.length = 0
  createLiveInterpreterSpy.mockReset()
}
