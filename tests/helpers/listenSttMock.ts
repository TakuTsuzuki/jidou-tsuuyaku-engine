import { vi, type Mock } from 'vitest'
import type { SttSessionOptions } from '../../src/main/pipeline/stt/SttProvider'
import type { SttEvent } from '../../src/main/pipeline/stt/SttProvider'

/**
 * src/main/pipeline/stt(createListenStt)のモック。
 * `vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))`
 * 生成順: ListenPipeline.start() は相手ch → meチャンネルの順に start する。
 */
export interface MockListenSession {
  opts: SttSessionOptions
  sendAudio: Mock
  flush: Mock
  close: Mock
  emit(e: SttEvent): void
  fail(err: Error): void
}

export const listenSessions: MockListenSession[] = []
export let listenStartAttempts = 0
export let remoteListenStartAttempts = 0

let startError: Error | null = null
let providerName = 'mock-stt'

/** 以降の start() を失敗させる(nullで解除) */
export function setListenSttStartError(err: Error | null): void {
  startError = err
}

export function setListenSttName(name: string): void {
  providerName = name
}

export function createListenStt(_opts?: { diarize?: boolean }): {
  name: string
  start(opts: SttSessionOptions): Promise<MockListenSession>
} {
  return {
    name: providerName,
    async start(opts: SttSessionOptions): Promise<MockListenSession> {
      listenStartAttempts++
      if ((opts.channel ?? 'remote') === 'remote') remoteListenStartAttempts++
      if (startError) throw startError
      const session: MockListenSession = {
        opts,
        sendAudio: vi.fn(),
        flush: vi.fn(),
        close: vi.fn().mockResolvedValue(undefined),
        emit: (e) => opts.onEvent(e),
        fail: (err) => opts.onError(err)
      }
      listenSessions.push(session)
      return session
    }
  }
}

export function resetListenSttMock(): void {
  listenSessions.length = 0
  listenStartAttempts = 0
  remoteListenStartAttempts = 0
  startError = null
  providerName = 'mock-stt'
}
