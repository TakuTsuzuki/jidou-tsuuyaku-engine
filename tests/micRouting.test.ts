import { describe, expect, it } from 'vitest'
import {
  acceptInterpreterUtterance,
  holdRealtimeAudio,
  myMicCaptureActive,
  remoteIngestPaused,
  routeMicFrame,
  SPEAK_MIX_AEC
} from '@shared/micRouting'

describe('SPEAK_MIX_AEC (S8-7 v3改)', () => {
  it('同一rendererの再生音による生声自己相殺を避けるため無効', () => {
    expect(SPEAK_MIX_AEC).toBe(false)
  })
})

// S7-4改2: マイクフレームの振り分け
describe('routeMicFrame (S7-4改2)', () => {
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

  it('live中はRealtime通訳とme書き起こしの両方へ流す', () => {
    expect(routeMicFrame('live', true)).toEqual({ toSpeak: true, toMe: true })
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
    expect(remoteIngestPaused('live')).toBe(false)
  })
})

describe('holdRealtimeAudio (S8-9)', () => {
  it('recording中はRealtime翻訳音声をバッファする', () => {
    expect(holdRealtimeAudio('recording')).toBe(true)
  })

  it('recording以外はRealtime翻訳音声を即時送出する', () => {
    expect(holdRealtimeAudio('idle')).toBe(false)
    expect(holdRealtimeAudio('translating')).toBe(false)
    expect(holdRealtimeAudio('speaking')).toBe(false)
    expect(holdRealtimeAudio('live')).toBe(false)
  })
})

// S7-4改2: 自分マイクのキャプチャを行う条件(renderer)
describe('myMicCaptureActive (S7-4改2)', () => {
  it('Listen中のidleはme書き起こしのためキャプチャする', () => {
    expect(myMicCaptureActive(true, 'idle')).toBe(true)
  })

  it('逐次通訳のAI翻訳中・発話中はListen中でもキャプチャ自体を停止する', () => {
    expect(myMicCaptureActive(true, 'translating')).toBe(false)
    expect(myMicCaptureActive(true, 'speaking')).toBe(false)
  })

  it('live中はListen状態にかかわらずキャプチャする', () => {
    expect(myMicCaptureActive(true, 'live')).toBe(true)
    expect(myMicCaptureActive(false, 'live')).toBe(true)
  })

  it('Listen停止中でも通訳モード録音中はキャプチャ(単体PTT動作)', () => {
    expect(myMicCaptureActive(false, 'recording')).toBe(true)
  })

  it('Listen停止中かつ非録音はキャプチャしない', () => {
    expect(myMicCaptureActive(false, 'idle')).toBe(false)
    expect(myMicCaptureActive(false, 'translating')).toBe(false)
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

// S7-11: マイク無音の検知(退行・ミュート・設定ミスの即時可視化)
import { SilentInputDetector } from '@shared/micRouting'

describe('S7-11 SilentInputDetector', () => {
  it('無音が窓時間続いたら一度だけ発火する', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 19; i++) expect(d.observe(10, 50)).toBe(false)
    expect(d.observe(10, 50)).toBe(true) // 1000ms到達
    expect(d.observe(10, 50)).toBe(false) // 二度目は出さない
  })

  it('有声フレームでカウントがリセットされる', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 19; i++) d.observe(10, 50)
    d.observe(500, 50) // 有声
    for (let i = 0; i < 19; i++) expect(d.observe(10, 50)).toBe(false)
    expect(d.observe(10, 50)).toBe(true)
  })

  it('resetで再度発火可能になる', () => {
    const d = new SilentInputDetector(120, 100)
    d.observe(10, 100)
    expect(d.observe(10, 100)).toBe(false)
    d.reset()
    expect(d.observe(10, 100)).toBe(true)
  })
})
