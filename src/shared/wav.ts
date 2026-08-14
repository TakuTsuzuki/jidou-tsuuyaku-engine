/**
 * WAV(PCM16 mono)ヘッダの生成・解析の一本化。
 * 旧実装は recorder.ts(Buffer版生成)/ localWhisper.ts(DataView版生成)/
 * speak.ts(解析)の3箇所に分散していた。mainプロセス専用(Buffer依存)。
 */

export const WAV_HEADER_BYTES = 44

/** 44バイトのWAVヘッダ(PCM16 mono)。dataBytesは後からoffset 0への上書きで確定できる */
export function buildWavHeader(dataBytes: number, sampleRate: number): Buffer {
  const b = Buffer.alloc(WAV_HEADER_BYTES)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + dataBytes, 4)
  b.write('WAVE', 8)
  b.write('fmt ', 12)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20) // PCM
  b.writeUInt16LE(1, 22) // mono
  b.writeUInt32LE(sampleRate, 24)
  b.writeUInt32LE(sampleRate * 2, 28) // byte rate
  b.writeUInt16LE(2, 32) // block align
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(dataBytes, 40)
  return b
}

/** PCM16サンプル列を単一のWAVバイト列にする(whisper-serverへのアップロード用) */
export function pcm16ToWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  const dataBytes = pcm.length * 2
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes)
  out.set(buildWavHeader(dataBytes, sampleRate))
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), WAV_HEADER_BYTES)
  return out
}

/**
 * S33-4b: WAV(PCM16 mono)からsampleRateとPCMデータを取り出す。
 * TTS WAVをネイティブ再生ヘルパー(audio-play --stream)へストリームするための解析。
 * PCM16(formatTag=1, 16bit)以外はundefined(壊れた入力をヘルパーへ流さない)
 */
export function parseWavPcm16(
  wav: Buffer
): { sampleRate: number; channels: number; data: Buffer } | undefined {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    return undefined
  }
  let sampleRate: number | undefined
  let channels: number | undefined
  let formatOk = false
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= wav.length) {
      const formatTag = wav.readUInt16LE(body)
      const bitsPerSample = wav.readUInt16LE(body + 14)
      channels = wav.readUInt16LE(body + 2)
      sampleRate = wav.readUInt32LE(body + 4)
      formatOk = formatTag === 1 && bitsPerSample === 16
    }
    if (id === 'data') {
      const dataBytes = Math.min(size, Math.max(0, wav.length - body))
      if (!formatOk || !sampleRate || !channels) return undefined
      return { sampleRate, channels, data: wav.subarray(body, body + dataBytes) }
    }
    offset = body + size + (size % 2)
  }
  return undefined
}

/** WAVの再生時間ms。チャンク走査でfmt/dataを探す(RIFF/WAVE以外はundefined) */
export function wavDurationMs(wav: Buffer): number | undefined {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    return undefined
  }
  let byteRate: number | undefined
  let dataBytes: number | undefined
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && size >= 12 && body + 12 <= wav.length) byteRate = wav.readUInt32LE(body + 8)
    if (id === 'data') {
      dataBytes = Math.min(size, Math.max(0, wav.length - body))
      break
    }
    offset = body + size + (size % 2)
  }
  if (!byteRate || dataBytes === undefined) return undefined
  return (dataBytes / byteRate) * 1000
}
