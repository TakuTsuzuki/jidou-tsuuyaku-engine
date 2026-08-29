export const NINJAMIC_WRITER_DIAGNOSTICS_V1_BYTES = 32
export type NinjaMicWriterPhase = 'Vacant' | 'Owned' | 'Retiring'
export type NinjaMicWriterDiagnosticsV1 = Readonly<{
  abiVersion: 1
  byteSize: 32
  phase: NinjaMicWriterPhase
  ownerClientId: number
  ownerGeneration: number
  ownerProcessId: number
  committedFrameCounter: bigint
}>

const PHASES: Readonly<Record<number, NinjaMicWriterPhase>> = { 0: 'Vacant', 1: 'Owned', 2: 'Retiring' }

/** Frozen nmws/v1 decoder. Every field is read explicitly; no struct/raw cast is used. */
export function decodeNinjaMicWriterDiagnosticsV1(bytes: Uint8Array): NinjaMicWriterDiagnosticsV1 {
  if (bytes.byteLength !== NINJAMIC_WRITER_DIAGNOSTICS_V1_BYTES) throw new Error('nmws-v1-byte-size')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const abiVersion = view.getUint32(0, true)
  const byteSize = view.getUint32(4, true)
  const phase = PHASES[view.getUint32(8, true)]
  if (abiVersion !== 1) throw new Error('nmws-v1-abi-version')
  if (byteSize !== NINJAMIC_WRITER_DIAGNOSTICS_V1_BYTES) throw new Error('nmws-v1-declared-byte-size')
  if (!phase) throw new Error('nmws-v1-phase')
  return {
    abiVersion: 1,
    byteSize: 32,
    phase,
    ownerClientId: view.getUint32(12, true),
    ownerGeneration: view.getUint32(16, true),
    ownerProcessId: view.getInt32(20, true),
    committedFrameCounter: view.getBigUint64(24, true)
  }
}
