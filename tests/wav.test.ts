import { describe, expect, it } from 'vitest'
import {
  buildWavHeader,
  parseWavPcm16,
  pcm16ToWav,
  wavDurationMs,
  WAV_HEADER_BYTES
} from '@shared/wav'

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

  // S33-4b: TTS WAVをネイティブ再生(audio-play --stream)へ流すためのPCM抽出
  describe('parseWavPcm16(ネイティブ再生のTTS入力)', () => {
    it('pcm16ToWav往復でsampleRateとPCMデータを取り出す', () => {
      const pcm = new Int16Array([0, 1000, -1000, 32767])
      const wav = Buffer.from(pcm16ToWav(pcm, 24_000))
      const parsed = parseWavPcm16(wav)
      expect(parsed?.sampleRate).toBe(24_000)
      expect(parsed && new Int16Array(parsed.data.buffer, parsed.data.byteOffset, 4)).toEqual(pcm)
    })

    it('非WAV・非PCM16はundefined(壊れたTTS出力で再生ヘルパーへゴミを流さない)', () => {
      expect(parseWavPcm16(Buffer.from('junk'))).toBeUndefined()
      // fmt=IEEE float(3)は対象外
      const floatWav = Buffer.from(pcm16ToWav(new Int16Array(4), 16_000))
      floatWav.writeUInt16LE(3, 20)
      expect(parseWavPcm16(floatWav)).toBeUndefined()
    })

    it('dataが切り詰められたWAVは実データ長で返す', () => {
      const header = buildWavHeader(32_000, 16_000)
      const truncated = Buffer.concat([header, Buffer.alloc(16_000)])
      expect(parseWavPcm16(truncated)?.data.byteLength).toBe(16_000)
    })
  })
})
