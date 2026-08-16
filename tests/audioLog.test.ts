import { describe, expect, it } from 'vitest'
import {
  parseAudioEventLines,
  foldAudioChunks,
  type AudioEvent
} from '@shared/meetingLog'

const open = (seq: number, path: string, channel: 'remote' | 'mic' | 'ai', startMs: number, sampleRate = 16_000): AudioEvent => ({
  v: 1,
  seq,
  at: startMs,
  kind: 'chunk-open',
  chunk: { path, channel, startMs, sampleRate }
})

/**
 * S35-4: audio.jsonl(音声チャンクのメタイベント)。
 * open/closeの対でクラッシュ中断を検知でき、purgedで「音声だけ削除して文字は残す」を表現する。
 */
describe('S35-4 audio.jsonlの畳み込み', () => {
  it('open→closeで完結したチャンクは尺つきでclosed', () => {
    const events: AudioEvent[] = [
      open(1, 'audio/remote-000.wav', 'remote', 0),
      { v: 1, seq: 2, at: 600_000, kind: 'chunk-close', path: 'audio/remote-000.wav', durationMs: 600_000 }
    ]
    expect(foldAudioChunks(events)).toEqual([
      {
        path: 'audio/remote-000.wav',
        channel: 'remote',
        startMs: 0,
        sampleRate: 16_000,
        durationMs: 600_000,
        closed: true,
        purged: false
      }
    ])
  })

  it('open行のみ=クラッシュ中断が検知できる(closed=false)', () => {
    const chunks = foldAudioChunks([open(1, 'audio/mic-000.wav', 'mic', 0)])
    expect(chunks[0].closed).toBe(false)
    expect(chunks[0].durationMs).toBeNull()
  })

  it('purgedは実体削除の印で、メタ(いつ・どのchか)は残る', () => {
    const events: AudioEvent[] = [
      open(1, 'audio/ai-000.wav', 'ai', 12_000, 24_000),
      { v: 1, seq: 2, at: 20_000, kind: 'chunk-close', path: 'audio/ai-000.wav', durationMs: 8_000 },
      { v: 1, seq: 3, at: 99_000, kind: 'purged', path: 'audio/ai-000.wav' }
    ]
    const [chunk] = foldAudioChunks(events)
    expect(chunk.purged).toBe(true)
    expect(chunk.channel).toBe('ai')
    expect(chunk.startMs).toBe(12_000)
    expect(chunk.durationMs).toBe(8_000)
  })

  it('3ch混在でもチャンクはpath単位で独立に畳まれる', () => {
    const events: AudioEvent[] = [
      open(1, 'audio/remote-000.wav', 'remote', 0),
      open(2, 'audio/mic-000.wav', 'mic', 0),
      open(3, 'audio/ai-000.wav', 'ai', 5_000, 24_000),
      { v: 1, seq: 4, at: 9_000, kind: 'chunk-close', path: 'audio/ai-000.wav', durationMs: 4_000 }
    ]
    const chunks = foldAudioChunks(events)
    expect(chunks).toHaveLength(3)
    expect(chunks.filter((c) => c.closed).map((c) => c.channel)).toEqual(['ai'])
  })

  it('壊れた行・未知kind・未知チャンネルは捨てて続行する(S35-6)', () => {
    const lines = [
      JSON.stringify(open(1, 'audio/remote-000.wav', 'remote', 0)),
      '{"v":1,"seq":2,"at":1,"kind":"chunk-open","chunk":{"path":"x","channel":"video","startMs":0,"sampleRate":1}}',
      '{"v":2,"seq":3,"at":2,"kind":"waveform","path":"y"}',
      '{"v":1,"seq":4,"at":3,"kind":"chunk-clo'
    ].join('\n')
    const { events, dropped } = parseAudioEventLines(lines)
    expect(events).toHaveLength(1)
    expect(dropped).toBe(3)
  })
})
