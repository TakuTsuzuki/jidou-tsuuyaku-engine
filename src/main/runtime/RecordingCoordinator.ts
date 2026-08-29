export type RecordingChannel = 'remote' | 'mic' | 'ai-sequential' | 'ai-live'
export type RecordingAuthorization = Readonly<{
  meetingId: string
  policyVersion: string
  locale: string
  storageMode: 'local'
  providerMode: 'none' | 'local-only' | 'cloud'
  attestedAt: string
}>
export type ConsentPart = Readonly<{ meetingId: string; meetingEpoch: number; recordingEpoch: number; partNumber: number; channel: RecordingChannel }>
export interface RecordingWriter { append(bytes: Uint8Array): void; close(): Promise<void> }
export interface RecordingCoordinatorDeps {
  meetingId: string
  meetingEpoch: number
  policyVersion: string
  openWriter(part: ConsentPart): RecordingWriter | Promise<RecordingWriter>
}
type RecordingState = 'Off' | 'Enabling' | 'On' | 'Disabling' | 'OffIncomplete' | 'Closed'
const CHANNELS: readonly RecordingChannel[] = ['remote', 'mic', 'ai-sequential', 'ai-live']

export class RecordingCoordinator {
  private state: RecordingState = 'Off'
  private recordingEpoch = 0
  private partNumber = 0
  private writers = new Map<RecordingChannel, RecordingWriter>()
  private disablePromise: Promise<{ ok: boolean; state: RecordingState; failedChannels?: readonly RecordingChannel[] }> | null = null

  constructor(private readonly deps: RecordingCoordinatorDeps) {}
  snapshot() { return { state: this.state, recordingEpoch: this.recordingEpoch, partNumber: this.partNumber } as const }

  async enable(authorization: RecordingAuthorization | null) {
    if (this.state !== 'Off' && this.state !== 'OffIncomplete') return { ok: false as const, reason: 'not-off' as const }
    if (!authorization) return { ok: false as const, reason: 'authorization-required' as const }
    if (authorization.meetingId !== this.deps.meetingId) return { ok: false as const, reason: 'meeting-mismatch' as const }
    if (authorization.policyVersion !== this.deps.policyVersion) return { ok: false as const, reason: 'policy-version-mismatch' as const }
    this.state = 'Enabling'
    const epoch = ++this.recordingEpoch
    const partNumber = ++this.partNumber
    const opened = new Map<RecordingChannel, RecordingWriter>()
    try {
      await Promise.all(CHANNELS.map(async (channel) => {
        const writer = await this.deps.openWriter({ meetingId: this.deps.meetingId, meetingEpoch: this.deps.meetingEpoch, recordingEpoch: epoch, partNumber, channel })
        opened.set(channel, writer)
      }))
    } catch {
      await Promise.allSettled([...opened.values()].map((writer) => writer.close()))
      this.state = 'Off'
      return { ok: false as const, reason: 'writer-open-failed' as const }
    }
    this.writers = opened
    this.state = 'On'
    return { ok: true as const, recordingEpoch: epoch, partNumber }
  }

  append(channel: RecordingChannel, bytes: Uint8Array): boolean {
    if (this.state !== 'On') return false
    const writer = this.writers.get(channel)
    if (!writer) return false
    writer.append(bytes)
    return true
  }

  disable(closeAfter: boolean) {
    if (this.disablePromise) return this.disablePromise
    if (this.state === 'Closed') return Promise.resolve({ ok: true, state: 'Closed' as const })
    if (this.state === 'Off') {
      if (closeAfter) this.state = 'Closed'
      return Promise.resolve({ ok: true, state: this.state })
    }
    this.state = 'Disabling'
    const detached = this.writers
    this.writers = new Map()
    this.disablePromise = (async () => {
      const results = await Promise.allSettled([...detached.entries()].map(async ([channel, writer]) => { await writer.close(); return channel }))
      const failed = results.flatMap((result, index) => result.status === 'rejected' ? [CHANNELS[index]!] : [])
      this.state = failed.length > 0 ? 'OffIncomplete' : closeAfter ? 'Closed' : 'Off'
      return failed.length > 0 ? { ok: false, state: this.state, failedChannels: failed } : { ok: true, state: this.state }
    })().finally(() => { this.disablePromise = null })
    return this.disablePromise
  }
}
