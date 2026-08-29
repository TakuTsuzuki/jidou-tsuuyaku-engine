/** Closed terminal facts emitted by the production playback/relay boundaries. */
export type PlaybackTerminalFact =
  | {
      kind: 'ninjamic-payload-committed'
      playbackGeneration: number
      playedFrames: number
      ownerClientId: number
      ownerGeneration: number
      ownerProcessId: number
      helperGeneration: string
      routeSequence: string
      descriptorSequence: string
      descriptorStartFrameCursor: string
      descriptorEndFrameCursor: string
      observedCommittedFrameCounter: string
      payloadByteCount: string
      payloadSha256: string
      confirmation: 'nmwr-v2-exact'
    }
  | {
      kind: 'driver-progress-observed'
      playbackGeneration: number
      playedFrames: number
      ownerClientId: number
      ownerGeneration: number
      ownerProcessId: number
      committedFrameCounterBefore: string
      committedFrameCounterAfter: string
      committedFramesObserved: string
      confirmation: 'payload-uncorrelated'
    }
  | {
      kind: 'playback-completed'
      playbackGeneration: number
      playedFrames: number
      routeProof: 'diagnostics-unavailable' | 'writer-not-owned' | 'writer-generation-changed' | 'counter-not-advanced'
    }
  | { kind: 'relay-provider-accepted'; providerGeneration: number; receiptId: string; confirmation: 'participant-unconfirmed' }
  | { kind: 'remote-delivery-ack'; ackId: string }
  | { kind: 'undelivered'; lastFact: 'none' | 'playback-completed'; reason: 'no-route' | 'route-closed' | 'backpressure' | 'cancelled-before-route' | 'provider-not-ready' | 'provider-rejected' }
  | { kind: 'cancelled'; playbackGeneration: number }
  | { kind: 'failed'; retryable: boolean; reason: 'deadline' | 'adapter-failed' | 'diagnostics-invalid' | 'invariant-violation' }

export type SpeechTerminalOutcome = PlaybackTerminalFact & { effectKey: string }

export function bindSpeechTerminalOutcome(effectKey: string, fact: PlaybackTerminalFact): SpeechTerminalOutcome {
  if (!effectKey || !fact || !['ninjamic-payload-committed', 'driver-progress-observed', 'playback-completed', 'relay-provider-accepted',
    'remote-delivery-ack', 'undelivered', 'cancelled', 'failed'].includes(fact.kind)) {
    return { effectKey, kind: 'failed', retryable: false, reason: 'invariant-violation' }
  }
  if (fact.kind === 'driver-progress-observed') {
    try {
      const before = BigInt(fact.committedFrameCounterBefore)
      const after = BigInt(fact.committedFrameCounterAfter)
      const observed = BigInt(fact.committedFramesObserved)
      if (before < 0n || after <= before || observed !== after - before || fact.ownerGeneration < 1) {
        return { effectKey, kind: 'failed', retryable: false, reason: 'invariant-violation' }
      }
    } catch {
      return { effectKey, kind: 'failed', retryable: false, reason: 'invariant-violation' }
    }
  }
  if (fact.kind === 'ninjamic-payload-committed') {
    try {
      const start = BigInt(fact.descriptorStartFrameCursor)
      const end = BigInt(fact.descriptorEndFrameCursor)
      const observed = BigInt(fact.observedCommittedFrameCounter)
      const bytes = BigInt(fact.payloadByteCount)
      if (start < 0n || end <= start || observed !== end || bytes <= 0n ||
        !/^[0-9a-f]{64}$/u.test(fact.payloadSha256)) {
        return { effectKey, kind: 'failed', retryable: false, reason: 'invariant-violation' }
      }
    } catch {
      return { effectKey, kind: 'failed', retryable: false, reason: 'invariant-violation' }
    }
  }
  return { ...fact, effectKey }
}

export function speechOutcomeLabel(outcome: SpeechTerminalOutcome): string {
  switch (outcome.kind) {
    case 'ninjamic-payload-committed': return 'NinjaMicへのpayload送出をnmwr/v2で確認済み'
    case 'driver-progress-observed': return 'driver進行を観測(payload送出は未確認)'
    case 'relay-provider-accepted': return 'relay provider受理済み(参加者提示未確認)'
    case 'remote-delivery-ack': return 'remote delivery ack確認済み'
    case 'playback-completed': return `再生完了・route未確認(${outcome.routeProof})`
    case 'undelivered': return `未送出(${outcome.reason})`
    case 'cancelled': return '送出取消'
    case 'failed': return `送出失敗(${outcome.reason}, retryable=${outcome.retryable})`
  }
}
