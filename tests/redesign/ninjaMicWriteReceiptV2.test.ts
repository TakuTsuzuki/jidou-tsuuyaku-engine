import { describe, expect, it } from 'vitest'
import {
  correlateNinjaMicPayloadV2,
  decodeNinjaMicWriteReceiptV2,
  NINJAMIC_WRITE_RECEIPT_V2_BYTES
} from '../../src/main/audio/NinjaMicWriteReceiptV2'

const receiptBytes = (): Uint8Array => {
  const bytes = new Uint8Array(NINJAMIC_WRITE_RECEIPT_V2_BYTES)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 2, true)
  view.setUint32(4, 112, true)
  view.setUint32(8, 7, true)
  view.setUint32(12, 9, true)
  view.setUint32(16, 1234, true)
  view.setBigUint64(24, 3n, true)
  view.setBigUint64(32, 4n, true)
  view.setBigUint64(40, 5n, true)
  view.setBigUint64(48, 100n, true)
  view.setBigUint64(56, 580n, true)
  view.setBigUint64(64, 580n, true)
  view.setBigUint64(72, 960n, true)
  bytes.fill(0xab, 80, 112)
  return bytes
}

describe('P23 nmwr/v2 proposed payload receipt consumer', () => {
  it('binds a full writer/helper/route/descriptor token plus payload length and SHA-256', () => {
    const receipt = decodeNinjaMicWriteReceiptV2(receiptBytes())
    expect(correlateNinjaMicPayloadV2({
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: 3n, routeSequence: 4n, descriptorSequence: 5n,
      descriptorStartFrameCursor: 100n, descriptorEndFrameCursor: 580n,
      payloadByteCount: 960n, payloadSha256: 'ab'.repeat(32)
    }, { kind: 'receipt-v2', receipt })).toEqual({ kind: 'payload-committed', receipt })
  })

  it.each([
    { kind: 'unsupported-v1' as const },
    { kind: 'timeout' as const },
    { kind: 'unknown' as const, reason: 'future-version' }
  ])('$kind is never payload success', (read) => {
    expect(correlateNinjaMicPayloadV2({
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: 3n, routeSequence: 4n, descriptorSequence: 5n,
      descriptorStartFrameCursor: 100n, descriptorEndFrameCursor: 580n,
      payloadByteCount: 960n, payloadSha256: 'ab'.repeat(32)
    }, read)).toMatchObject({ kind: 'not-confirmed' })
  })

  it('rejects mutation of descriptor identity or payload hash and rejects v1 bytes', () => {
    const receipt = decodeNinjaMicWriteReceiptV2(receiptBytes())
    expect(correlateNinjaMicPayloadV2({
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: 3n, routeSequence: 4n, descriptorSequence: 6n,
      descriptorStartFrameCursor: 100n, descriptorEndFrameCursor: 580n,
      payloadByteCount: 960n, payloadSha256: 'ab'.repeat(32)
    }, { kind: 'receipt-v2', receipt })).toEqual({ kind: 'not-confirmed', reason: 'receipt-mismatch' })
    expect(() => decodeNinjaMicWriteReceiptV2(new Uint8Array(32))).toThrow('nmwr-v2-byte-size')
  })

  it('frame cursor mutation is never payload success', () => {
    const receipt = decodeNinjaMicWriteReceiptV2(receiptBytes())
    expect(correlateNinjaMicPayloadV2({
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: 3n, routeSequence: 4n, descriptorSequence: 5n,
      descriptorStartFrameCursor: 101n, descriptorEndFrameCursor: 580n,
      payloadByteCount: 960n, payloadSha256: 'ab'.repeat(32)
    }, { kind: 'receipt-v2', receipt })).toEqual({ kind: 'not-confirmed', reason: 'receipt-mismatch' })
  })

  it('driver observed counter must equal the descriptor end cursor', () => {
    const bytes = receiptBytes()
    new DataView(bytes.buffer).setBigUint64(64, 579n, true)
    expect(() => decodeNinjaMicWriteReceiptV2(bytes)).toThrow('nmwr-v2-invariant')
  })
})
