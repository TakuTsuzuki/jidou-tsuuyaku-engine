import { createHash, type Hash } from 'node:crypto'
import type { NinjaMicDescriptorTransport } from './AudioRouteCoordinator'
import {
  encodeNinjaMicDescriptorV1,
  NINJAMIC_MAX_DATA_CREDITS_V1,
  type NinjaMicHelperAckV1
} from './NinjaMicHelperProtocolV1'
import { StreamingIntegerUpsamplerV1 } from './StreamingIntegerUpsamplerV1'

export type MixerChunkOutcome =
  | { kind: 'sent'; routed: boolean; creditIndex: number; descriptorSequenceU64: bigint; startFrameIndex: bigint; endFrameIndex: bigint; payloadSha256: string }
  | { kind: 'backpressure'; reason: 'credit-exhausted' | 'chunk-too-large'; retryable: true }
  | { kind: 'closed' | 'epoch-invalid'; retryable: false }

export interface MixerSealReport {
  kind: 'flushed' | 'timeout-incomplete'
  residualDescriptorSequences: bigint[]
  finalObservedCommittedFrameCounter: bigint
}

const correlate = (ack: NinjaMicHelperAckV1, helperGeneration: bigint, descriptorSequence: bigint, routeSequence: bigint): void => {
  if (ack.helperGeneration !== helperGeneration || ack.descriptorSequence !== descriptorSequence ||
    ack.routeSequence !== routeSequence) throw new Error('ack-correlation-invalid')
}

/** Authority-lane mixer with exact five-credit admission and single-flight seal/drain. */
export class AudioOutputMixer {
  private readonly upsampler: StreamingIntegerUpsamplerV1
  private readonly freeCredits = Array.from({ length: NINJAMIC_MAX_DATA_CREDITS_V1 }, (_value, index) => index)
  private readonly pending = new Map<bigint, Promise<MixerChunkOutcome>>()
  private descriptorSequence = 0n
  private routeSequence = 0n
  private fullWriterToken = 0n
  private sourceSequence = 1n
  private sealed = true
  private unprovenPrefix = false
  private sealFlight: Promise<MixerSealReport> | null = null
  private readonly payloadHash: Hash = createHash('sha256')
  private payloadByteCount = 0n
  private lastSubmittedEndCursor = 0n

  constructor(
    private readonly transport: NinjaMicDescriptorTransport,
    readonly helperGeneration: bigint,
    sourceRateHz: number,
    private readonly deadlineMs = 5_000
  ) {
    this.upsampler = new StreamingIntegerUpsamplerV1(sourceRateHz)
  }

  async openRoute(routeSequence: bigint): Promise<void> {
    if (!this.sealed || this.routeSequence !== 0n) throw new Error('route-already-open')
    this.routeSequence = routeSequence
    const descriptorSequence = ++this.descriptorSequence
    const ack = await this.transport.exchange(encodeNinjaMicDescriptorV1({
      kind: 'open', helperGeneration: this.helperGeneration, descriptorSequence, routeSequence
    }), this.deadlineMs)
    correlate(ack, this.helperGeneration, descriptorSequence, routeSequence)
    if (ack.ackKind !== 'route-ready' || ack.status !== 'ready') throw new Error('route-not-ready')
    this.fullWriterToken = ack.fullWriterToken
    this.sealed = false
  }

  submitSourceChunk(sourceSequenceU64: bigint, samples: Float32Array): Promise<MixerChunkOutcome> {
    if (this.sealed) return Promise.resolve({ kind: 'closed', retryable: false })
    if (sourceSequenceU64 !== this.sourceSequence) return Promise.resolve({ kind: 'epoch-invalid', retryable: false })
    if (this.freeCredits.length === 0) {
      return Promise.resolve({ kind: 'backpressure', reason: 'credit-exhausted', retryable: true })
    }
    const creditIndex = this.freeCredits.shift()!
    let samples48kMono: Float32Array
    try { samples48kMono = this.upsampler.push(sourceSequenceU64, samples) } catch (error) {
      this.freeCredits.unshift(creditIndex)
      if (error instanceof Error && error.message === 'source-sequence-invalid') {
        return Promise.resolve({ kind: 'epoch-invalid', retryable: false })
      }
      throw error
    }
    if (samples48kMono.length > 512) {
      this.freeCredits.unshift(creditIndex)
      return Promise.resolve({ kind: 'backpressure', reason: 'chunk-too-large', retryable: true })
    }
    this.sourceSequence++
    const descriptorSequence = ++this.descriptorSequence
    const payloadSha256 = createHash('sha256').update(Buffer.from(
      samples48kMono.buffer, samples48kMono.byteOffset, samples48kMono.byteLength
    )).digest('hex')
    const operation = this.exchangeData(descriptorSequence, creditIndex, samples48kMono, payloadSha256)
      .finally(() => {
        this.pending.delete(descriptorSequence)
        this.freeCredits.push(creditIndex)
        this.freeCredits.sort((left, right) => left - right)
      })
    this.pending.set(descriptorSequence, operation)
    return operation
  }

  /** Consume the source EOS tail using the same bounded DATA credit path. */
  finishSource(sourceSequenceU64: bigint): Promise<MixerChunkOutcome> {
    if (this.sealed) return Promise.resolve({ kind: 'closed', retryable: false })
    if (sourceSequenceU64 !== this.sourceSequence) return Promise.resolve({ kind: 'epoch-invalid', retryable: false })
    if (this.freeCredits.length === 0) {
      return Promise.resolve({ kind: 'backpressure', reason: 'credit-exhausted', retryable: true })
    }
    const samples48kMono = this.upsampler.finish(sourceSequenceU64)
    const creditIndex = this.freeCredits.shift()!
    this.sourceSequence++
    const descriptorSequence = ++this.descriptorSequence
    const payloadSha256 = createHash('sha256').update(Buffer.from(
      samples48kMono.buffer, samples48kMono.byteOffset, samples48kMono.byteLength
    )).digest('hex')
    const operation = this.exchangeData(descriptorSequence, creditIndex, samples48kMono, payloadSha256)
      .finally(() => {
        this.pending.delete(descriptorSequence)
        this.freeCredits.push(creditIndex)
        this.freeCredits.sort((left, right) => left - right)
      })
    this.pending.set(descriptorSequence, operation)
    return operation
  }

  sealAndDrain(): Promise<MixerSealReport> {
    if (this.sealFlight) return this.sealFlight
    this.sealed = true
    this.sealFlight = this.sealAndDrainOnce()
    return this.sealFlight
  }

  payloadEvidence(): { payloadByteCount: bigint; payloadSha256: string } {
    if (!this.sealed || this.pending.size > 0) throw new Error('payload-evidence-before-seal')
    return {
      payloadByteCount: this.payloadByteCount,
      payloadSha256: this.payloadHash.copy().digest('hex')
    }
  }

  private async exchangeData(
    descriptorSequence: bigint,
    creditIndex: number,
    samples48kMono: Float32Array,
    payloadSha256: string
  ): Promise<MixerChunkOutcome> {
    const ack = await this.transport.exchange(encodeNinjaMicDescriptorV1({
      kind: 'data', helperGeneration: this.helperGeneration, descriptorSequence,
      routeSequence: this.routeSequence, fullWriterToken: this.fullWriterToken, creditIndex, samples48kMono
    }), this.deadlineMs)
    correlate(ack, this.helperGeneration, descriptorSequence, this.routeSequence)
    if (ack.ackKind !== 'data-terminal' || ack.creditIndex !== creditIndex || ack.fullWriterToken !== this.fullWriterToken ||
      ack.payloadSha256 !== payloadSha256) throw new Error('data-ack-invalid')
    if (ack.status !== 'data-submitted') {
      this.unprovenPrefix = true
      throw new Error(`data-not-submitted:${ack.error}`)
    }
    const routed = !this.unprovenPrefix && ack.observedCommittedFrameCounter >= ack.descriptorSubmittedEndCursor
    if (!routed) this.unprovenPrefix = true
    const payloadBytes = Buffer.from(
      samples48kMono.buffer, samples48kMono.byteOffset, samples48kMono.byteLength
    )
    this.payloadHash.update(payloadBytes)
    this.payloadByteCount += BigInt(payloadBytes.byteLength)
    this.lastSubmittedEndCursor = ack.descriptorSubmittedEndCursor
    return {
      kind: 'sent', routed, creditIndex, descriptorSequenceU64: descriptorSequence,
      startFrameIndex: ack.descriptorStartFrameCursor, endFrameIndex: ack.descriptorSubmittedEndCursor,
      payloadSha256
    }
  }

  private async sealAndDrainOnce(): Promise<MixerSealReport> {
    const residualDescriptorSequences: bigint[] = []
    const entries = [...this.pending.entries()]
    const settled = await Promise.allSettled(entries.map(([, operation]) => operation))
    settled.forEach((result, index) => { if (result.status === 'rejected') residualDescriptorSequences.push(entries[index][0]) })
    const descriptorSequence = ++this.descriptorSequence
    try {
      const ack = await this.transport.exchange(encodeNinjaMicDescriptorV1({
        kind: 'drain', helperGeneration: this.helperGeneration, descriptorSequence,
        routeSequence: this.routeSequence, fullWriterToken: this.fullWriterToken
      }), this.deadlineMs)
      correlate(ack, this.helperGeneration, descriptorSequence, this.routeSequence)
      if (ack.ackKind !== 'drain-terminal' || ack.status !== 'route-drained' ||
        ack.fullWriterToken !== this.fullWriterToken) throw new Error('drain-ack-invalid')
      const proven = !this.unprovenPrefix &&
        ack.observedCommittedFrameCounter >= this.lastSubmittedEndCursor
      return {
        kind: residualDescriptorSequences.length === 0 && proven ? 'flushed' : 'timeout-incomplete',
        residualDescriptorSequences,
        finalObservedCommittedFrameCounter: ack.observedCommittedFrameCounter
      }
    } catch {
      this.transport.fence('drain-incomplete')
      residualDescriptorSequences.push(descriptorSequence)
      return { kind: 'timeout-incomplete', residualDescriptorSequences, finalObservedCommittedFrameCounter: 0n }
    }
  }
}
