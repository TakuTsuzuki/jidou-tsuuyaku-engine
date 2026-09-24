import { vi, type Mock } from 'vitest'
import type {
  SttSessionCapabilities,
  SttSessionOptions
} from '../../src/main/pipeline/stt/SttProvider'
import type { SttEvent } from '../../src/main/pipeline/stt/SttProvider'
import { SELECTABLE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { toWireV1 } from '../../src/shared/generated/languageCapabilities'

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
  capabilities?: Readonly<SttSessionCapabilities>
  emit(e: SttEvent): void
  fail(err: Error): void
}

export const listenSessions: MockListenSession[] = []
export let listenStartAttempts = 0
export let remoteListenStartAttempts = 0

let startError: Error | null = null
let providerName = 'mock-stt'
let capabilities: Readonly<SttSessionCapabilities> | undefined

/** 以降の start() を失敗させる(nullで解除) */
export function setListenSttStartError(err: Error | null): void {
  startError = err
}

export function setListenSttName(name: string): void {
  providerName = name
}

export function setListenSttCapabilities(value?: Readonly<SttSessionCapabilities>): void {
  capabilities = value
}

/** 本物の createListenStt と同じ入口(S62-5/CORE-4): 認識言語は8言語だけ。並走言語は外れたら落とす */
const selectable = (language: string | undefined): boolean =>
  SELECTABLE_LANGUAGE_IDS.some((id) => toWireV1(id) === language)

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
      if (!selectable(opts.language)) {
        throw new Error('Select one of the eight supported speech languages before starting recognition')
      }
      if (opts.secondaryLanguage !== undefined && !selectable(opts.secondaryLanguage)) {
        opts = { ...opts, secondaryLanguage: undefined }
      }
      const session: MockListenSession = {
        opts,
        capabilities,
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
  capabilities = undefined
}
