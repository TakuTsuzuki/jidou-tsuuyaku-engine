// S8: リアルタイム通訳レーン(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import {
  chooseSpeakLane,
  parseRealtimeEvent,
  resample16to24
} from '../src/main/pipeline/translate/realtimeSpeech'

describe('S8-1 chooseSpeakLane: レーン選択', () => {
  it('OpenAIキーがあればrealtime、なければローカル段階パイプライン', () => {
    expect(chooseSpeakLane(true)).toBe('realtime')
    expect(chooseSpeakLane(false)).toBe('local')
  })
})

describe('S8-2 resample16to24: 16kHz→24kHz線形補間', () => {
  it('長さが3/2倍になる(800サンプル/50ms → 1200サンプル)', () => {
    expect(resample16to24(new Int16Array(800)).length).toBe(1200)
  })

  it('定常信号は値を保つ', () => {
    const out = resample16to24(new Int16Array([1000, 1000, 1000, 1000]))
    expect([...out].every((v) => v === 1000)).toBe(true)
  })

  it('線形ランプは中間値を補間する', () => {
    const out = resample16to24(new Int16Array([0, 300, 600, 900]))
    // pos = i*2/3: [0, 200, 400, 600, 800] → 補間値は単調増加
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1])
    expect(out[0]).toBe(0)
    expect(out[3]).toBe(600)
  })
})

describe('S8-3 parseRealtimeEvent: サーバイベントのパース', () => {
  it('output_audio.delta → PCMバッファ', () => {
    const pcm = Buffer.from(new Int16Array([1, -1, 32767]).buffer)
    const ev = parseRealtimeEvent(
      JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') })
    )
    expect(ev).toEqual({ kind: 'audio', pcm })
  })

  it('input/output transcript delta', () => {
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'session.input_transcript.delta', delta: 'こん' }))
    ).toEqual({ kind: 'inputTranscript', delta: 'こん' })
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'session.output_transcript.delta', delta: 'He' }))
    ).toEqual({ kind: 'outputTranscript', delta: 'He' })
  })

  it('errorイベントはメッセージを取り出す', () => {
    expect(
      parseRealtimeEvent(JSON.stringify({ type: 'error', error: { message: 'bad' } }))
    ).toEqual({ kind: 'error', message: 'bad' })
  })

  it('未知タイプ・壊れたJSONはnull(セッションを止めない)', () => {
    expect(parseRealtimeEvent(JSON.stringify({ type: 'session.created' }))).toBeNull()
    expect(parseRealtimeEvent('{oops')).toBeNull()
  })
})
