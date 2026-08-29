import { createHash } from 'node:crypto'

export const NINJAMIC_DESCRIPTOR_BYTES_V1 = 32_928
export const NINJAMIC_DESCRIPTOR_HEADER_BYTES_V1 = 160
export const NINJAMIC_DESCRIPTOR_PAYLOAD_BYTES_V1 = 32_768
export const NINJAMIC_ACK_BYTES_V1 = 168
export const NINJAMIC_MAX_DATA_CREDITS_V1 = 5
export const NINJAMIC_DEVICE_RING_SLOTS_V1 = 16
export const NINJAMIC_MAX_DATA_FRAMES_V1 = 512

const MAX_COUNTER = 0xffff_ffff_ffff_fffen
const ZERO_HASH = Buffer.alloc(32)

export type NinjaMicDescriptorV1 =
  | { kind: 'open'; helperGeneration: bigint; descriptorSequence: bigint; routeSequence: bigint }
  | {
      kind: 'data'; helperGeneration: bigint; descriptorSequence: bigint; routeSequence: bigint
      fullWriterToken: bigint; creditIndex: number; samples48kMono: Float32Array
    }
  | {
      kind: 'drain'; helperGeneration: bigint; descriptorSequence: bigint; routeSequence: bigint
      fullWriterToken: bigint
    }

export interface NinjaMicHelperAckV1 {
  ackKind: 'route-ready' | 'data-terminal' | 'drain-terminal' | 'route-failed'
  status: 'ready' | 'data-submitted' | 'data-not-submitted' | 'data-rejected' | 'route-drained' | 'route-fenced'
  error: 'none' | 'invalid-frame' | 'generation' | 'sequence' | 'route' | 'token' | 'unsupported-route-format' | 'capacity' | 'deadline' | 'invariant'
  helperGeneration: bigint
  descriptorSequence: bigint
  routeSequence: bigint
  fullWriterToken: bigint
  creditIndex: number
  helperRenderChannels: number
  helperRenderFormat: number
  helperRenderSampleRateHz: number
  sourceFrameCount: number
  deviceFrameCount: number
  submittedFrameCount: number
  descriptorStartFrameCursor: bigint
  descriptorSubmittedEndCursor: bigint
  payloadSha256: string
  observedCommittedFrameCounter: bigint
}

const hash = (bytes: Uint8Array): Buffer => createHash('sha256').update(bytes).digest()
const validCounter = (value: bigint): boolean => value >= 1n && value <= MAX_COUNTER
const assertCounter = (value: bigint, name: string): void => {
  if (!validCounter(value)) throw new Error(`${name}-invalid`)
}
const plainFloat32 = (value: Float32Array): boolean =>
  Object.getPrototypeOf(value) === Float32Array.prototype &&
  value.buffer instanceof ArrayBuffer && !(value.buffer instanceof SharedArrayBuffer)

/** Exact NMRD/1 encoder. The returned bytes own a synchronous copy of caller samples. */
export function encodeNinjaMicDescriptorV1(value: NinjaMicDescriptorV1): Buffer {
  assertCounter(value.helperGeneration, 'helper-generation')
  assertCounter(value.descriptorSequence, 'descriptor-sequence')
  assertCounter(value.routeSequence, 'route-sequence')
  const bytes = Buffer.alloc(NINJAMIC_DESCRIPTOR_BYTES_V1)
  bytes.write('NMRD', 0, 'ascii')
  bytes.writeUInt16LE(1, 4)
  bytes.writeUInt16LE(value.kind === 'open' ? 1 : value.kind === 'data' ? 2 : 3, 6)
  bytes.writeUInt32LE(NINJAMIC_DESCRIPTOR_BYTES_V1, 8)
  bytes.writeUInt32LE(NINJAMIC_DESCRIPTOR_HEADER_BYTES_V1, 12)
  bytes.writeBigUInt64LE(value.helperGeneration, 16)
  bytes.writeBigUInt64LE(value.descriptorSequence, 24)
  bytes.writeBigUInt64LE(value.routeSequence, 32)
  bytes.writeUInt16LE(0xffff, 48)
  if (value.kind === 'open') {
    bytes.writeUInt16LE(16, 52)
    bytes.writeUInt16LE(2, 54)
    bytes.writeUInt32LE(48_000, 60)
  } else if (value.kind === 'data') {
    assertCounter(value.fullWriterToken, 'writer-token')
    if (!Number.isInteger(value.creditIndex) || value.creditIndex < 0 || value.creditIndex >= NINJAMIC_MAX_DATA_CREDITS_V1) {
      throw new Error('credit-index-invalid')
    }
    if (!plainFloat32(value.samples48kMono) || value.samples48kMono.length < 1 ||
      value.samples48kMono.length > NINJAMIC_MAX_DATA_FRAMES_V1) throw new Error('invalid-sample')
    bytes.writeBigUInt64LE(value.fullWriterToken, 40)
    bytes.writeUInt16LE(value.creditIndex, 48)
    bytes.writeUInt16LE(1, 50)
    bytes.writeUInt16LE(1, 52)
    bytes.writeUInt16LE(2, 54)
    bytes.writeUInt32LE(48_000, 56)
    bytes.writeUInt32LE(48_000, 60)
    bytes.writeUInt32LE(value.samples48kMono.length, 64)
    bytes.writeUInt32LE(NINJAMIC_MAX_DATA_FRAMES_V1, 68)
    const payloadBytes = value.samples48kMono.length * Float32Array.BYTES_PER_ELEMENT
    bytes.writeUInt32LE(payloadBytes, 72)
    const ownedSamples = new Float32Array(value.samples48kMono)
    for (let index = 0; index < ownedSamples.length; index++) {
      if (!Number.isFinite(ownedSamples[index])) throw new Error('invalid-sample')
      bytes.writeFloatLE(ownedSamples[index], NINJAMIC_DESCRIPTOR_HEADER_BYTES_V1 + index * 4)
    }
    hash(bytes.subarray(NINJAMIC_DESCRIPTOR_HEADER_BYTES_V1, NINJAMIC_DESCRIPTOR_HEADER_BYTES_V1 + payloadBytes)).copy(bytes, 80)
  } else {
    assertCounter(value.fullWriterToken, 'writer-token')
    bytes.writeBigUInt64LE(value.fullWriterToken, 40)
  }
  hash(bytes).copy(bytes, 112)
  return bytes
}

const ACK_KINDS = ['route-ready', 'data-terminal', 'drain-terminal', 'route-failed'] as const
const ACK_STATUS = ['ready', 'data-submitted', 'data-not-submitted', 'data-rejected', 'route-drained', 'route-fenced'] as const
const ACK_ERRORS = ['none', 'invalid-frame', 'generation', 'sequence', 'route', 'token', 'unsupported-route-format', 'capacity', 'deadline', 'invariant'] as const

export function decodeNinjaMicHelperAckV1(input: Uint8Array): NinjaMicHelperAckV1 {
  if (input.byteLength !== NINJAMIC_ACK_BYTES_V1) throw new Error('ack-size-invalid')
  const bytes = Buffer.from(input)
  if (bytes.toString('ascii', 0, 4) !== 'NMAK' || bytes.readUInt16LE(4) !== 1 ||
    bytes.readUInt32LE(8) !== NINJAMIC_ACK_BYTES_V1 || bytes.subarray(160).some((value) => value !== 0)) {
    throw new Error('ack-structure-invalid')
  }
  const expectedHash = Buffer.from(bytes.subarray(120, 152))
  bytes.fill(0, 120, 152)
  if (!hash(bytes).equals(expectedHash)) throw new Error('ack-hash-invalid')
  const ackKind = ACK_KINDS[bytes.readUInt16LE(6) - 1]
  const status = ACK_STATUS[bytes.readUInt32LE(12) - 1]
  const error = ACK_ERRORS[bytes.readUInt16LE(50)]
  if (!ackKind || !status || !error) throw new Error('ack-enum-invalid')
  const ack: NinjaMicHelperAckV1 = {
    ackKind, status, error,
    helperGeneration: bytes.readBigUInt64LE(16), descriptorSequence: bytes.readBigUInt64LE(24),
    routeSequence: bytes.readBigUInt64LE(32), fullWriterToken: bytes.readBigUInt64LE(40),
    creditIndex: bytes.readUInt16LE(48), helperRenderChannels: bytes.readUInt16LE(52),
    helperRenderFormat: bytes.readUInt16LE(54), helperRenderSampleRateHz: bytes.readUInt32LE(56),
    sourceFrameCount: bytes.readUInt32LE(60), deviceFrameCount: bytes.readUInt32LE(64),
    submittedFrameCount: bytes.readUInt32LE(68), descriptorStartFrameCursor: bytes.readBigUInt64LE(72),
    descriptorSubmittedEndCursor: bytes.readBigUInt64LE(80), payloadSha256: bytes.subarray(88, 120).toString('hex'),
    observedCommittedFrameCounter: bytes.readBigUInt64LE(152)
  }
  validateAckMatrix(ack)
  return ack
}

function validateAckMatrix(ack: NinjaMicHelperAckV1): void {
  assertCounter(ack.helperGeneration, 'ack-helper-generation')
  assertCounter(ack.descriptorSequence, 'ack-descriptor-sequence')
  assertCounter(ack.routeSequence, 'ack-route-sequence')
  const controlCredit = ack.creditIndex === 0xffff
  const exactFormat = ack.helperRenderChannels === 16 && ack.helperRenderFormat === 2 && ack.helperRenderSampleRateHz === 48_000
  const zeroPayload = ack.payloadSha256 === ZERO_HASH.toString('hex')
  if (ack.ackKind === 'route-ready') {
    if (ack.status !== 'ready' || ack.error !== 'none' || !controlCredit || !exactFormat || !validCounter(ack.fullWriterToken) ||
      ack.sourceFrameCount !== 0 || ack.deviceFrameCount !== 0 || ack.submittedFrameCount !== 0 || !zeroPayload) throw new Error('ack-matrix-invalid')
    return
  }
  if (ack.ackKind === 'data-terminal') {
    if (controlCredit || ack.creditIndex >= NINJAMIC_MAX_DATA_CREDITS_V1 || !exactFormat || !validCounter(ack.fullWriterToken)) throw new Error('ack-matrix-invalid')
    if (ack.status === 'data-submitted' && ack.error === 'none' && ack.sourceFrameCount >= 1 &&
      ack.sourceFrameCount <= NINJAMIC_MAX_DATA_FRAMES_V1 && ack.deviceFrameCount === ack.sourceFrameCount &&
      ack.submittedFrameCount === ack.deviceFrameCount &&
      ack.descriptorSubmittedEndCursor === ack.descriptorStartFrameCursor + BigInt(ack.submittedFrameCount) && !zeroPayload) return
    if (ack.status === 'data-not-submitted' && ['token', 'deadline', 'invariant'].includes(ack.error) &&
      ack.sourceFrameCount >= 1 && ack.deviceFrameCount === ack.sourceFrameCount &&
      ack.submittedFrameCount < ack.deviceFrameCount && ack.observedCommittedFrameCounter === 0n && !zeroPayload) return
    if (ack.status === 'data-rejected' && ack.error !== 'none' && ack.sourceFrameCount === 0 &&
      ack.deviceFrameCount === 0 && ack.submittedFrameCount === 0 && ack.descriptorStartFrameCursor === 0n &&
      ack.descriptorSubmittedEndCursor === 0n && ack.observedCommittedFrameCounter === 0n) return
    throw new Error('ack-matrix-invalid')
  }
  if (ack.ackKind === 'drain-terminal') {
    if (ack.status !== 'route-drained' || ack.error !== 'none' || !controlCredit || !exactFormat ||
      !validCounter(ack.fullWriterToken) || ack.sourceFrameCount !== 0 || ack.deviceFrameCount !== 0 ||
      ack.submittedFrameCount !== 0 || ack.descriptorStartFrameCursor !== ack.descriptorSubmittedEndCursor || !zeroPayload) {
      throw new Error('ack-matrix-invalid')
    }
    return
  }
  if (ack.status !== 'route-fenced' || ack.error === 'none' || !controlCredit || ack.fullWriterToken !== 0n ||
    ack.helperRenderChannels !== 0 || ack.helperRenderFormat !== 0 || ack.helperRenderSampleRateHz !== 0 ||
    ack.sourceFrameCount !== 0 || ack.deviceFrameCount !== 0 || ack.submittedFrameCount !== 0 ||
    ack.descriptorStartFrameCursor !== 0n || ack.descriptorSubmittedEndCursor !== 0n || !zeroPayload ||
    ack.observedCommittedFrameCounter !== 0n) throw new Error('ack-matrix-invalid')
}

/** Test/helper-only canonical ACK encoder; production consumes only decodeNinjaMicHelperAckV1. */
export function encodeNinjaMicHelperAckV1(value: Omit<NinjaMicHelperAckV1, 'payloadSha256'> & { payloadSha256?: string }): Buffer {
  const bytes = Buffer.alloc(NINJAMIC_ACK_BYTES_V1)
  bytes.write('NMAK', 0, 'ascii'); bytes.writeUInt16LE(1, 4)
  bytes.writeUInt16LE(ACK_KINDS.indexOf(value.ackKind) + 1, 6); bytes.writeUInt32LE(NINJAMIC_ACK_BYTES_V1, 8)
  bytes.writeUInt32LE(ACK_STATUS.indexOf(value.status) + 1, 12)
  bytes.writeBigUInt64LE(value.helperGeneration, 16); bytes.writeBigUInt64LE(value.descriptorSequence, 24)
  bytes.writeBigUInt64LE(value.routeSequence, 32); bytes.writeBigUInt64LE(value.fullWriterToken, 40)
  bytes.writeUInt16LE(value.creditIndex, 48); bytes.writeUInt16LE(ACK_ERRORS.indexOf(value.error), 50)
  bytes.writeUInt16LE(value.helperRenderChannels, 52); bytes.writeUInt16LE(value.helperRenderFormat, 54)
  bytes.writeUInt32LE(value.helperRenderSampleRateHz, 56); bytes.writeUInt32LE(value.sourceFrameCount, 60)
  bytes.writeUInt32LE(value.deviceFrameCount, 64); bytes.writeUInt32LE(value.submittedFrameCount, 68)
  bytes.writeBigUInt64LE(value.descriptorStartFrameCursor, 72); bytes.writeBigUInt64LE(value.descriptorSubmittedEndCursor, 80)
  Buffer.from(value.payloadSha256 ?? ZERO_HASH.toString('hex'), 'hex').copy(bytes, 88)
  bytes.writeBigUInt64LE(value.observedCommittedFrameCounter, 152)
  hash(bytes).copy(bytes, 120)
  return bytes
}
