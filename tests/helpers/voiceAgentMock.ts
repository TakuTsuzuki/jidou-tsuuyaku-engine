import { vi } from 'vitest'

interface Session {
  sendAudio24(frame: ArrayBuffer): void
  close(): void
}

export const voiceAgentStarts = vi.fn()

export class VoiceAgent {
  private session: Session | null = null

  constructor(_options?: unknown) {}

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
}
