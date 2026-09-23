/**
 * S60-7: only main supplies activity and monotonic time; this guard owns no timers.
 * S60-10: `topic` warnings come from the on-device end-of-meeting check. Speech is
 * the very thing being judged there, so ongoing input does not cancel them.
 */
export type MeetingIdleReason = 'quiet' | 'topic'
export type MeetingIdleState =
  | null
  | { kind: 'warning'; id: number; remainingSeconds: number; reason: MeetingIdleReason }
  | { kind: 'stopping'; id: number }
  | { kind: 'failed'; id: number }

type IdlePhase =
  | { kind: 'inactive' }
  | { kind: 'monitoring'; lastActivityAt: number }
  | { kind: 'warning'; id: number; deadline: number; reason: MeetingIdleReason }
  | { kind: 'stopping'; id: number }
  | { kind: 'failed'; id: number }

export class MeetingIdleGuard {
  private phase: IdlePhase = { kind: 'inactive' }
  private previousListening = false
  private generation = 0
  private readonly quietMs: number
  private readonly warningMs: number

  constructor({ quietMs, warningMs }: { quietMs: number; warningMs: number }) {
    this.quietMs = quietMs
    this.warningMs = warningMs
  }

  setListening(active: boolean, now: number): void {
    if (active === this.previousListening) return
    this.previousListening = active
    if (active) {
      this.generation++
      this.phase = { kind: 'monitoring', lastActivityAt: now }
    } else if (this.phase.kind !== 'stopping' && this.phase.kind !== 'failed') {
      this.phase = { kind: 'inactive' }
    }
  }

  observeActivity(now: number): void {
    if (this.phase.kind === 'monitoring' ||
      (this.phase.kind === 'warning' && this.phase.reason === 'quiet')) {
      this.phase = { kind: 'monitoring', lastActivityAt: now }
    }
  }

  /** S60-10: an end-of-meeting judgement opens the same warning only while nothing else is shown. */
  suggestEnd(now: number): number | null {
    if (this.phase.kind !== 'monitoring') return null
    const id = ++this.generation
    this.phase = { kind: 'warning', id, deadline: now + this.warningMs, reason: 'topic' }
    return id
  }

  monitoring(): boolean { return this.phase.kind === 'monitoring' }

  poll(now: number): MeetingIdleState {
    if (this.phase.kind === 'monitoring' && now - this.phase.lastActivityAt >= this.quietMs) {
      this.phase = { kind: 'warning', id: ++this.generation, deadline: now + this.warningMs, reason: 'quiet' }
    }
    return this.snapshot(now)
  }

  snapshot(now: number): MeetingIdleState {
    switch (this.phase.kind) {
      case 'inactive':
      case 'monitoring':
        return null
      case 'warning':
        return {
          kind: 'warning',
          id: this.phase.id,
          remainingSeconds: Math.max(0, Math.ceil((this.phase.deadline - now) / 1_000)),
          reason: this.phase.reason
        }
      case 'stopping':
      case 'failed':
        return { ...this.phase }
    }
  }

  continue(id: number, now: number): boolean {
    if (this.phase.kind !== 'warning' || this.phase.id !== id) return false
    this.phase = { kind: 'monitoring', lastActivityAt: now }
    return true
  }

  claimStop(id: number): boolean {
    if ((this.phase.kind !== 'warning' && this.phase.kind !== 'failed') || this.phase.id !== id) return false
    this.phase = { kind: 'stopping', id }
    return true
  }

  beginExternalStop(): number | null {
    if (this.phase.kind === 'stopping') return null
    const id = ++this.generation
    this.phase = { kind: 'stopping', id }
    return id
  }

  expired(now: number): number | null {
    return this.phase.kind === 'warning' && now >= this.phase.deadline ? this.phase.id : null
  }

  finishStop(id: number, error: boolean): void {
    if (this.phase.kind !== 'stopping' || this.phase.id !== id) return
    this.phase = error ? { kind: 'failed', id } : { kind: 'inactive' }
  }
}
