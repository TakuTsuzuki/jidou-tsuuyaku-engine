import { describe, expect, it } from 'vitest'
import { buildWavHeader, pcm16ToWav, wavDurationMs, WAV_HEADER_BYTES } from '@shared/wav'

describe('shared/wav: WAVヘッダの生成と解析(S6-10/S8-5)', () => {
  it('pcm16ToWavの出力をwavDurationMsが正しく解析する(往復)', () => {
    const oneSecond = new Int16Array(16_000)
    const wav = Buffer.from(pcm16ToWav(oneSecond, 16_000))
    expect(wav.length).toBe(WAV_HEADER_BYTES + 32_000)
    expect(wavDurationMs(wav)).toBe(1000)
  })

  it('buildWavHeaderのdataBytes/byteRateから再生時間を計算する', () => {
    const header = buildWavHeader(8_000, 16_000) // 0.25秒分
    const wav = Buffer.concat([header, Buffer.alloc(8_000)])
    expect(wavDurationMs(wav)).toBe(250)
  })

  it('RIFF/WAVEでないバッファはundefined(speaking固着ウォッチドッグの入力ガード)', () => {
    expect(wavDurationMs(Buffer.alloc(0))).toBeUndefined()
    expect(wavDurationMs(Buffer.from('not a wav file at all'))).toBeUndefined()
  })

  it('dataが切り詰められたWAVは実データ長で計算する', () => {
    const header = buildWavHeader(32_000, 16_000)
    const truncated = Buffer.concat([header, Buffer.alloc(16_000)]) // 半分しかない
    expect(wavDurationMs(truncated)).toBe(500)
  })
})
