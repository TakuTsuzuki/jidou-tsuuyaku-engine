import type { TranscriptSegment } from '@shared/types'
import { buildMeetingTopicPrompt, parseMeetingTopicVerdict, type MeetingTopicCheckOptions,
  type MeetingTopicPrompt } from '@shared/meetingTopic'

/**
 * S60-10: every `intervalMs` of listening, ask the on-device model whether the meeting has
 * ended. A verdict only opens the shared S60-7 warning; the stop itself stays with it.
 */
export class MeetingTopicWatch {
  private listeningSince: number | null = null
  private lastCheckAt = 0
  private inFlight = false
  private generation = 0

  constructor(private readonly deps: {
    intervalMs: number
    check: MeetingTopicCheckOptions
    now: () => number
    listening: () => boolean
    /** The shared warning is free (no quiet warning or stop in progress). */
    canSuggest: () => boolean
    segments: () => readonly TranscriptSegment[]
    /** On-device model only; null when unavailable. */
    judge: (prompt: MeetingTopicPrompt) => Promise<string | null>
    suggest: () => void
  }) {}

  tick(): void {
    const now = this.deps.now()
    if (!this.deps.listening()) {
      if (this.listeningSince !== null) this.generation++
      this.listeningSince = null
      return
    }
    if (this.listeningSince === null) {
      this.listeningSince = now
      this.lastCheckAt = now
    }
    if (this.inFlight || now - this.lastCheckAt < this.deps.intervalMs) return
    this.lastCheckAt = now
    if (!this.deps.canSuggest()) return
    const prompt = buildMeetingTopicPrompt(this.deps.segments(), this.deps.check)
    if (!prompt) return
    const generation = this.generation
    this.inFlight = true
    void this.deps.judge(prompt).then((answer) => {
      if (answer === null || generation !== this.generation || !this.deps.listening()) return
      if (parseMeetingTopicVerdict(answer) === 'ended' && this.deps.canSuggest()) this.deps.suggest()
    }).catch(() => { /* a failed check is a skipped check */ }).finally(() => {
      this.inFlight = false
    })
  }

  /** "Continue" restarts the interval, so the same conversation is not re-judged at once. */
  restartInterval(): void { this.lastCheckAt = this.deps.now() }
}
