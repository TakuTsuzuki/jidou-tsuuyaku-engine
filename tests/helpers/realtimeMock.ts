import { vi } from 'vitest'
import type { Lang } from '@shared/types'

/**
 * src/main/pipeline/translate/realtimeSpeech のモック。
 * `vi.mock('../src/main/pipeline/translate/realtimeSpeech', () => import('./helpers/realtimeMock'))`
 *
 * 旧テストの `callbacks[i]` 生成順インデックス依存をやめ、生成された
 * セッションインスタンス(sessions)経由でイベント発火・引数検証を行う。
 */
export type RealtimeTestEvent =
  | { kind: 'audio'; pcm: Buffer }
  | { kind: 'inputTranscript'; delta: string }
  | { kind: 'outputTranscript'; delta: string }
  | { kind: 'error'; message: string }

export const sessions: MockRealtimeSession[] = []
export const closeSpy = vi.fn()

/** 本物と同じシグネチャ(S8-1) */
export function chooseSpeakLane(hasOpenAiKey: boolean): 'realtime' | 'local' {
  return hasOpenAiKey ? 'realtime' : 'local'
}

export class MockRealtimeSession {
  readonly sentAudio: ArrayBuffer[] = []
  readonly contextUpdates: string[] = []
  targetLang: Lang
  context: string
  closed = false

  constructor(
    readonly apiKey: string,
    targetLang: Lang,
    private cb: { onEvent: (ev: RealtimeTestEvent) => void },
    opts: { context?: string } = {}
  ) {
    if (typeof cb?.onEvent !== 'function') {
      throw new Error('RealtimeTranslateSession mock: callbacks.onEvent is required')
    }
    this.targetLang = targetLang
    this.context = opts.context ?? ''
    sessions.push(this)
  }

  emit(ev: RealtimeTestEvent): void {
    this.cb.onEvent(ev)
  }

  sendAudio(frame: ArrayBuffer): void {
    this.sentAudio.push(frame)
  }

  sendAudio24(frame: ArrayBuffer): void {
    this.sentAudio.push(frame)
  }

  updateContext(context: string): void {
    this.context = context
    this.contextUpdates.push(context)
  }

  setTargetLang(lang: Lang): void {
    this.targetLang = lang
  }

  close(): void {
    this.closed = true
    closeSpy()
  }
}

export { MockRealtimeSession as RealtimeTranslateSession }

export function resetRealtimeMock(): void {
  sessions.length = 0
  closeSpy.mockReset()
}
