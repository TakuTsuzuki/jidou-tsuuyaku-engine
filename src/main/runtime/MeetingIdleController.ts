import { MeetingIdleGuard, type MeetingIdleReason, type MeetingIdleState } from '@shared/meetingIdle'
import { SILENT_INPUT_RMS } from '@shared/micRouting'

/** Main owns the deadline and termination; renderer visibility cannot keep a meeting running. */
export class MeetingIdleController {
  private readonly guard: MeetingIdleGuard
  private manualStopId: number | null = null
  private stopReason: MeetingIdleReason = 'quiet'
  constructor(private readonly deps: {
    quietMs: number; warningMs: number
    now: () => number; listening: () => boolean; busy: () => boolean
    stop: () => Promise<void>
    onStopped?: (reason: MeetingIdleReason) => void
    onContinued?: () => void
  }) {
    this.guard = new MeetingIdleGuard(deps)
  }

  setListening(active: boolean): void { this.guard.setListening(active, this.deps.now()) }
  observeInputLevel(rms: number): void {
    if (Number.isFinite(rms) && rms >= SILENT_INPUT_RMS) this.guard.observeActivity(this.deps.now())
  }
  resetGrace(): void { this.guard.observeActivity(this.deps.now()) }
  snapshot(): MeetingIdleState { return this.guard.snapshot(this.deps.now()) }

  /** S60-10: true while the shared warning is free to show an end-of-meeting suggestion. */
  canSuggestEnd(): boolean {
    this.guard.setListening(this.deps.listening(), this.deps.now())
    return this.deps.listening() && this.guard.monitoring()
  }
  suggestEnd(): boolean { return this.guard.suggestEnd(this.deps.now()) !== null }

  beginExternalStop(): number | null {
    this.guard.setListening(this.deps.listening(), this.deps.now())
    const id = this.guard.beginExternalStop()
    if (id !== null) this.manualStopId = id
    return id
  }

  finishExternalStop(id: number, error: boolean): void {
    this.guard.setListening(this.deps.listening(), this.deps.now())
    this.guard.finishStop(id, error)
    if (!error && this.manualStopId === id) this.manualStopId = null
  }

  tick(): void {
    const now = this.deps.now()
    this.guard.setListening(this.deps.listening(), now)
    if (this.deps.busy()) this.guard.observeActivity(now)
    this.guard.poll(now)
    const expired = this.guard.expired(now)
    if (expired !== null) void this.stop(expired).catch(() => { /* failed state remains visible for retry */ })
  }

  async respond(value: unknown): Promise<void> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-idle-response')
    const input = value as Record<string, unknown>
    if (Object.keys(input).sort().join(',') !== 'action,id' ||
      !Number.isSafeInteger(input.id) || (input.action !== 'continue' && input.action !== 'stop')) {
      throw new Error('invalid-idle-response')
    }
    this.guard.setListening(this.deps.listening(), this.deps.now())
    if (input.action === 'stop') return this.stop(input.id as number)
    if (!this.guard.continue(input.id as number, this.deps.now())) throw new Error('stale-idle-warning')
    this.deps.onContinued?.()
  }

  private async stop(id: number): Promise<void> {
    const shown = this.guard.snapshot(this.deps.now())
    if (!this.guard.claimStop(id)) throw new Error('stale-idle-warning')
    // A retry from the failed state keeps the reason of the warning that started it.
    if (shown?.kind === 'warning') this.stopReason = shown.reason
    const reason = this.stopReason
    try {
      await this.deps.stop()
      this.guard.setListening(this.deps.listening(), this.deps.now())
      const current = this.guard.snapshot(this.deps.now())
      const owned = current?.kind === 'stopping' && current.id === id
      this.guard.finishStop(id, false)
      if (owned && this.manualStopId !== id) this.deps.onStopped?.(reason)
      if (this.manualStopId === id) this.manualStopId = null
    } catch (error) {
      this.guard.setListening(this.deps.listening(), this.deps.now())
      this.guard.finishStop(id, true)
      throw error
    }
  }
}
