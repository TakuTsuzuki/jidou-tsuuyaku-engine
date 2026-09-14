import { vi, type Mock } from 'vitest'
import type { SttEvent, SttSessionOptions } from '../../src/main/pipeline/stt/SttProvider'

/**
 * src/main/pipeline/stt/localWhisper のモック。
 * `vi.mock('../src/main/pipeline/stt/localWhisper', () => import('./helpers/localWhisperMock'))`
 */
export interface MockSttSession {
  opts: SttSessionOptions
  sendAudio: Mock
  flush: Mock
  close: Mock
  emit(e: SttEvent): void
  fail(err: Error): void
}

export const sttSessions: MockSttSession[] = []

let startError: Error | null = null

/** 次回以降の start() を失敗させる(nullで解除) */
export function setSttStartError(err: Error | null): void {
  startError = err
}

export class LocalWhisperStt {
  constructor(_cfg?: unknown) {}

  async start(opts: SttSessionOptions): Promise<MockSttSession> {
    if (startError) throw startError
    const session: MockSttSession = {
      opts,
      sendAudio: vi.fn(),
      flush: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
      emit: (e) => opts.onEvent(e),
      fail: (err) => opts.onError(err)
    }
    sttSessions.push(session)
    return session
  }
}

export function stopWhisperServer(): void {}

export function resetLocalWhisperMock(): void {
  sttSessions.length = 0
  startError = null
}

/** Shared session fixture for the current Apple-only recognizer tests. */
export class AppleSpeechStt extends LocalWhisperStt { readonly name = 'apple-speech' }
