import { vi } from 'vitest'

interface Session {
  sendAudio24(frame: ArrayBuffer): void
  close(): void
}

export const voiceAgentStarts = vi.fn()

interface VoiceAgentMockOptions {
  onError?(message: string): void
  onInputLost?(reason: string): void
}
let latestOptions: VoiceAgentMockOptions | undefined
/** 最後に作られた VoiceAgent の options(取り込み喪失などの callback を試験から起こす) */
export const lastVoiceAgentOptions = (): VoiceAgentMockOptions | undefined => latestOptions

export class VoiceAgent {
  private session: Session | null = null

  constructor(options?: unknown) {
    latestOptions = options as VoiceAgentMockOptions | undefined
  }

  start(deviceName: string, session: Session): void {
    this.session = session
    voiceAgentStarts(deviceName, session)
  }

  stop(): void {
    const session = this.session
    this.session = null
    session?.close()
  }
}

export function resetVoiceAgentMock(): void {
  voiceAgentStarts.mockReset()
  latestOptions = undefined
}
