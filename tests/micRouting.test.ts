import { describe, expect, it } from 'vitest'
import {
  acceptInterpreterUtterance,
  myMicCaptureActive,
  remoteIngestPaused,
  routeMicFrame
} from '@shared/micRouting'

// S7-4: マイクフレームの振り分け
describe('routeMicFrame (S7-4)', () => {
  it('通訳モード録音中はSpeakのみへ(Listen中でもmeへは流さない)', () => {
    expect(routeMicFrame('recording', true)).toEqual({ toSpeak: true, toMe: false })
    expect(routeMicFrame('recording', false)).toEqual({ toSpeak: true, toMe: false })
  })

  it('idleかつListen中はme書き起こしのみへ', () => {
    expect(routeMicFrame('idle', true)).toEqual({ toSpeak: false, toMe: true })
  })

  it('idleでListen停止中はどこへも流さない', () => {
    expect(routeMicFrame('idle', false)).toEqual({ toSpeak: false, toMe: false })
  })

  it('translating/speaking中は破棄(通訳確定後の独り言を書き起こさない)', () => {
    expect(routeMicFrame('translating', true)).toEqual({ toSpeak: false, toMe: false })
    expect(routeMicFrame('speaking', true)).toEqual({ toSpeak: false, toMe: false })
  })
})

// S4-2(改): 相手チャンネルの一時停止はTTS発話中のみ
describe('remoteIngestPaused (S4-2)', () => {
  it('TTS発話中のみ停止(モニタ音の再取込防止)', () => {
    expect(remoteIngestPaused('speaking')).toBe(true)
  })

  it('通訳モード録音中・翻訳中も相手の書き起こしは継続する', () => {
    expect(remoteIngestPaused('recording')).toBe(false)
    expect(remoteIngestPaused('translating')).toBe(false)
    expect(remoteIngestPaused('idle')).toBe(false)
  })
})

// S7-1(v3): 自分マイクの常時キャプチャを行う条件(renderer)
describe('myMicCaptureActive (S7-1)', () => {
  it('Listen中は全フェーズで常時キャプチャ(タップ方式ではルーティング概念なし)', () => {
    for (const phase of ['idle', 'recording', 'translating', 'speaking'] as const) {
      expect(myMicCaptureActive(true, phase)).toBe(true)
    }
  })

  it('Listen停止中でも通訳モード録音中はキャプチャ(単体PTT動作)', () => {
    expect(myMicCaptureActive(false, 'recording')).toBe(true)
  })

  it('Listen停止中(かつ非録音)はキャプチャしない', () => {
    expect(myMicCaptureActive(false, 'idle')).toBe(false)
    expect(myMicCaptureActive(false, 'speaking')).toBe(false)
  })
})

// S4-5: 通訳モードの言語ゲート(相手の声の混入対策)
describe('acceptInterpreterUtterance (S4-5)', () => {
  it('自分の言語と判定された発話は受理', () => {
    expect(acceptInterpreterUtterance('ja', 'ja')).toBe(true)
  })

  it('自分の言語以外(=混入した相手の声)は破棄', () => {
    expect(acceptInterpreterUtterance('en', 'ja')).toBe(false)
    expect(acceptInterpreterUtterance('zh', 'ja')).toBe(false)
    expect(acceptInterpreterUtterance('ja', 'en')).toBe(false)
  })

  it('言語不明(判定なし)は受理(取りこぼし防止)', () => {
    expect(acceptInterpreterUtterance(undefined, 'ja')).toBe(true)
  })
})
