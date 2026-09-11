export const NINJAMIC_WRITE_RECEIPT_V2_BYTES = 112

/**
 * Frozen nmwr/v2 DATA_TERMINAL receipt. All integers are little-endian.
 * Unlike nmws/v1's global counter, this record identifies one descriptor payload.
 */
export type NinjaMicWriteReceiptV2 = Readonly<{
  abiVersion: 2
  byteSize: 112
  ownerClientId: number
  ownerGeneration: number
  ownerProcessId: number
  helperGeneration: bigint
  routeSequence: bigint
  descriptorSequence: bigint
  descriptorStartFrameCursor: bigint
  descriptorEndFrameCursor: bigint
  observedCommittedFrameCounter: bigint
  payloadByteCount: bigint
  payloadSha256: string
}>

export type NinjaMicWriteReceiptRead =
  | { readonly kind: 'receipt-v2'; readonly receipt: NinjaMicWriteReceiptV2 }
  | { readonly kind: 'unsupported-v1' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'unknown'; readonly reason: string }

export type ExpectedNinjaMicPayloadV2 = Readonly<{
  ownerClientId: number
  ownerGeneration: number
  ownerProcessId: number
  helperGeneration: bigint
  routeSequence: bigint
  descriptorSequence: bigint
  descriptorStartFrameCursor: bigint
  descriptorEndFrameCursor: bigint
  payloadByteCount: bigint
  payloadSha256: string
}>

export type NinjaMicPayloadCorrelation =
  | { readonly kind: 'payload-committed'; readonly receipt: NinjaMicWriteReceiptV2 }
  | { readonly kind: 'not-confirmed'; readonly reason: 'unsupported-v1' | 'timeout' | 'unknown' | 'receipt-mismatch' }

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export function decodeNinjaMicWriteReceiptV2(bytes: Uint8Array): NinjaMicWriteReceiptV2 {
  if (bytes.byteLength !== NINJAMIC_WRITE_RECEIPT_V2_BYTES) throw new Error('nmwr-v2-byte-size')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== 2) throw new Error('nmwr-v2-abi-version')
  if (view.getUint32(4, true) !== NINJAMIC_WRITE_RECEIPT_V2_BYTES) throw new Error('nmwr-v2-declared-byte-size')
  const receipt: NinjaMicWriteReceiptV2 = {
    abiVersion: 2,
    byteSize: 112,
    ownerClientId: view.getUint32(8, true),
    ownerGeneration: view.getUint32(12, true),
    ownerProcessId: view.getInt32(16, true),
    helperGeneration: view.getBigUint64(24, true),
    routeSequence: view.getBigUint64(32, true),
    descriptorSequence: view.getBigUint64(40, true),
    descriptorStartFrameCursor: view.getBigUint64(48, true),
    descriptorEndFrameCursor: view.getBigUint64(56, true),
    observedCommittedFrameCounter: view.getBigUint64(64, true),
    payloadByteCount: view.getBigUint64(72, true),
    payloadSha256: hex(bytes.subarray(80, 112))
  }
  // Client ID zero is reserved for HAL host requests, never an app IO client.
  if (view.getUint32(20, true) !== 0 || receipt.ownerClientId === 0 || receipt.ownerGeneration === 0 ||
    receipt.ownerProcessId <= 0 || receipt.helperGeneration === 0n || receipt.routeSequence === 0n ||
    receipt.descriptorSequence === 0n || receipt.descriptorEndFrameCursor <= receipt.descriptorStartFrameCursor ||
    receipt.observedCommittedFrameCounter !== receipt.descriptorEndFrameCursor ||
    receipt.payloadByteCount === 0n || /^0+$/u.test(receipt.payloadSha256)) throw new Error('nmwr-v2-invariant')
  return Object.freeze(receipt)
}

export function correlateNinjaMicPayloadV2(
  expected: ExpectedNinjaMicPayloadV2,
  read: NinjaMicWriteReceiptRead
): NinjaMicPayloadCorrelation {
  if (read.kind !== 'receipt-v2') {
    return { kind: 'not-confirmed', reason: read.kind === 'unknown' ? 'unknown' : read.kind }
  }
  const actual = read.receipt
  const matches = actual.ownerClientId === expected.ownerClientId &&
    actual.ownerGeneration === expected.ownerGeneration && actual.ownerProcessId === expected.ownerProcessId &&
    actual.helperGeneration === expected.helperGeneration && actual.routeSequence === expected.routeSequence &&
    actual.descriptorSequence === expected.descriptorSequence &&
    actual.descriptorStartFrameCursor === expected.descriptorStartFrameCursor &&
    actual.descriptorEndFrameCursor === expected.descriptorEndFrameCursor &&
    actual.payloadByteCount === expected.payloadByteCount &&
    actual.payloadSha256 === expected.payloadSha256.toLowerCase()
  return matches
    ? { kind: 'payload-committed', receipt: actual }
    : { kind: 'not-confirmed', reason: 'receipt-mismatch' }
}
