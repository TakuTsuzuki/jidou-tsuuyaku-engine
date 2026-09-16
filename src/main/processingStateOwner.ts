import {
  beginLeavingBoost,
  boostSelected,
  degradeBoost,
  markLeavingBoostRetryRequired,
  withBoostEntry,
  type BoostDegradedReason,
  type BoostEntry,
  type MeetingProcessingState
} from '@shared/processingState'

export type ProcessingStateEvent =
  | { readonly type: 'replace'; readonly state: MeetingProcessingState }
  | { readonly type: 'entry_resolved'; readonly entry: BoostEntry }
  | { readonly type: 'cloud_degraded'; readonly reason: BoostDegradedReason }
  | { readonly type: 'leave_cleanup_failed'; readonly token: LeaveCleanupToken }
  | { readonly type: 'authority_loss_started' }
  | {
      readonly type: 'leave_cleanup_completed'
      readonly token: LeaveCleanupToken
      readonly state: Extract<MeetingProcessingState, { kind: 'local' }>
    }

const RECOVERY_RANK = { automatic_bounded: 0, next_meeting: 1, after_user_action: 2, none: 3 } as const
function recoveryRank(
  recovery: Extract<MeetingProcessingState, { kind: 'boost_degraded' }>['recovery']
): number {
  return RECOVERY_RANK[recovery]
}

export interface LeaveCleanupToken {
  readonly stateRevision: number
  readonly meetingGeneration: number
  readonly meetingId: string | null
  readonly cause: Extract<MeetingProcessingState, { kind: 'boost_leaving' }>['cause']
}

export interface CloudEffectToken {
  readonly stateRevision: number
  readonly meetingGeneration: number
  readonly meetingId: string
  readonly intentId: string
  readonly relayEpoch: number
  readonly accountEpoch: number
}

/**
 * Main-process SSoT for user-visible processing state and cloud-effect grants.
 * Ports publish facts; only this owner reduces and publishes the resulting union.
 */
export class ProcessingStateOwner {
  private current: MeetingProcessingState
  private revision = 0

  constructor(
    initial: MeetingProcessingState,
    private readonly publish: (state: MeetingProcessingState) => void,
    private readonly currentAccountEpoch: () => number = () => 0
  ) {
    this.current = initial
  }

  snapshot(): MeetingProcessingState {
    return this.current
  }

  dispatch(event: ProcessingStateEvent): MeetingProcessingState {
    let next: MeetingProcessingState
    switch (event.type) {
      case 'replace':
      case 'leave_cleanup_completed':
        next = event.state
        break
      case 'entry_resolved':
        next = withBoostEntry(this.current, event.entry)
        break
      case 'cloud_degraded': {
        const degraded = degradeBoost(this.current, event.reason)
        // AP-94 (F10): 既に縮退中なら recovery を後続理由で緩めない(none > after_user_action > next_meeting > automatic_bounded)。
        // 緩めると「利用者操作が必要」な縮退が relay 断の connection_failed で「自動回復中」に化ける。
        next = degraded.kind === 'boost_degraded' && this.current.kind === 'boost_degraded' &&
          recoveryRank(this.current.recovery) > recoveryRank(degraded.recovery)
          ? { ...degraded, recovery: this.current.recovery }
          : degraded
        break
      }
      case 'leave_cleanup_failed':
        next = this.authorizesLeaveCleanup(event.token)
          ? markLeavingBoostRetryRequired(this.current)
          : this.current
        break
      case 'authority_loss_started':
        next = boostSelected(this.current)
          ? beginLeavingBoost(this.current, 'authority_lost', [
              'audio_route', 'simultaneous', 'cloud_session', 'retry', 'account'
            ])
          : this.current
        break
    }
    if (next === this.current) return this.current
    if (next.scope.generation < this.current.scope.generation) return this.current
    // Once cleanup begins, only its owner may publish the terminal Local state.
    // Late relay/provider callbacks cannot revive a legal-looking Boost state.
    const cleanupRetry = this.current.kind === 'boost_leaving' &&
      this.current.cleanup === 'retry_required' &&
      next.kind === 'boost_leaving' && next.cleanup === 'pending' &&
      next.scope.generation === this.current.scope.generation &&
      next.scope.meetingId === this.current.scope.meetingId &&
      next.cause === this.current.cause
    const cleanupCompleted = event.type === 'leave_cleanup_completed' &&
      this.authorizesLeaveCleanup(event.token)
    const cleanupFailed = event.type === 'leave_cleanup_failed' &&
      this.authorizesLeaveCleanup(event.token)
    const authorityTakeover = event.type === 'authority_loss_started' &&
      next.kind === 'boost_leaving' && next.cause === 'authority_lost'
    if (this.current.kind === 'boost_leaving' &&
      !cleanupRetry && !cleanupCompleted && !cleanupFailed && !authorityTakeover) {
      return this.current
    }
    this.current = next
    this.revision += 1
    this.publish(next)
    return next
  }

  captureLeaveCleanup(): LeaveCleanupToken | null {
    const state = this.current
    if (state.kind !== 'boost_leaving' || state.cleanup !== 'pending') return null
    return {
      stateRevision: this.revision,
      meetingGeneration: state.scope.generation,
      meetingId: state.scope.meetingId,
      cause: state.cause
    }
  }

  private authorizesLeaveCleanup(token: LeaveCleanupToken): boolean {
    const state = this.current
    return state.kind === 'boost_leaving' && state.cleanup === 'pending' &&
      this.revision === token.stateRevision &&
      state.scope.generation === token.meetingGeneration &&
      state.scope.meetingId === token.meetingId && state.cause === token.cause
  }

  captureCloudEffect(relayEpoch: number): CloudEffectToken | null {
    const state = this.current
    const recoverable = state.kind === 'boost_degraded' && state.recovery !== 'none'
    // An already-active Boost may replace its relay epoch when the user
    // explicitly changes a cloud lane (for example Listen -> Simultaneous).
    // The token still binds revision, meeting, intent, relay and account.
    if (state.kind !== 'boost_starting' && state.kind !== 'boost_active' && !recoverable) return null
    if (state.scope.meetingId === null) return null
    return {
      stateRevision: this.revision,
      meetingGeneration: state.scope.generation,
      meetingId: state.scope.meetingId,
      intentId: state.intentId,
      relayEpoch,
      accountEpoch: this.currentAccountEpoch()
    }
  }

  authorizesCloudEffect(token: CloudEffectToken, relayEpoch: number | null): boolean {
    const state = this.current
    if (this.revision !== token.stateRevision || relayEpoch !== token.relayEpoch) return false
    if (this.currentAccountEpoch() !== token.accountEpoch) return false
    if (state.kind !== 'boost_starting' && state.kind !== 'boost_active' &&
      state.kind !== 'boost_degraded') return false
    if (state.kind === 'boost_degraded' && state.recovery === 'none') return false
    return state.scope.generation === token.meetingGeneration &&
      state.scope.meetingId === token.meetingId &&
      state.intentId === token.intentId
  }
}
