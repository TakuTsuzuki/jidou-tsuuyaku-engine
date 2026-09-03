import { describe, expect, it } from 'vitest'
import {
  acceptInterpreterUtterance,
  forceResumeLimitMs,
  holdRealtimeAudio,
  myMicCaptureActive,
  pauseStart,
  routeMicFrame,
  shouldForceResume
} from '@shared/micRouting'

describe('S7-8 フェーズ別の取込停止クロック', () => {
  it('translating単独で30秒を超過したら強制復帰する', () => {
    const pausedSince = pauseStart(null, true, 'idle', 'translating', 10_000)

    expect(
      shouldForceResume(pausedSince, 40_001, forceResumeLimitMs('translating'))
    ).toBe(true)
  })

  it('recordingは125秒に達するまで強制復帰しない', () => {
    const pausedSince = pauseStart(null, true, 'idle', 'recording', 10_000)

    expect(shouldForceResume(pausedSince, 134_999, forceResumeLimitMs('recording'))).toBe(false)
    expect(shouldForceResume(pausedSince, 135_000, forceResumeLimitMs('recording'))).toBe(true)
  })

  it('live中は停止時間にかかわらず強制復帰しない (S17-8)', () => {
    const pausedSince = pauseStart(null, true, 'idle', 'live', 10_000)

    expect(shouldForceResume(pausedSince, Number.MAX_SAFE_INTEGER, forceResumeLimitMs('live'))).toBe(
      false
    )
  })
})

// S7-4改4: マイクフレームの振り分け(規則は改3から不変。源はS33-4aでネイティブ取込へ)
describe('routeMicFrame (S7-4改4)', () => {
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

  it('S17-5: live中はS-Tを唯一のme情報源としrendererフレームを破棄する', () => {
    expect(routeMicFrame('live', true)).toEqual({ toSpeak: false, toMe: false })
    expect(routeMicFrame('live', false)).toEqual({ toSpeak: false, toMe: false })
  })
})

// S4-2(v3): 相手チャンネルはいかなるフェーズでも停止しない。
// 旧remoteIngestPausedは撤廃(挙動検証は listenGate.test.ts / logArbiter.test.ts / V11)。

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

// S7-4改4: 自分マイクの取込区間の判定(S33-4a以降はmainのMicSessionControllerが消費)
describe('myMicCaptureActive (S7-4改4)', () => {
  it('Listen中のidleはme書き起こしのためキャプチャする', () => {
    expect(myMicCaptureActive(true, 'idle')).toBe(true)
  })

  it('逐次通訳のAI翻訳中・発話中はListen中でもキャプチャ自体を停止する', () => {
    expect(myMicCaptureActive(true, 'translating')).toBe(false)
    expect(myMicCaptureActive(true, 'speaking')).toBe(false)
  })

  it('live中は専用VoiceAgentだけが所有するため通常MicSessionを停止する', () => {
    expect(myMicCaptureActive(true, 'live')).toBe(false)
    expect(myMicCaptureActive(false, 'live')).toBe(false)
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
  it('S1-4/S1-8: STTの英語名・地域付きコードを正規化してから比較する(CORE-5: zh)', () => {
    expect(acceptInterpreterUtterance('japanese', 'ja')).toBe(true)
    expect(acceptInterpreterUtterance('ja-JP', 'ja')).toBe(true)
    expect(acceptInterpreterUtterance('zh-CN', 'zh')).toBe(true)
  })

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

describe('S7-11/S40-1 SilentInputDetector', () => {
  it('無音が窓時間続いたらsilentを返す', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 19; i++) expect(d.observe(10, 50)).toBeNull()
    expect(d.observe(10, 50)).toBe('silent') // 1000ms到達
  })

  it('S40-1: 無音が続く限り窓ごとに再発火する(自己修復を1回で打ち切らない)', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 20; i++) d.observe(10, 50)
    for (let i = 0; i < 19; i++) expect(d.observe(10, 50)).toBeNull()
    expect(d.observe(10, 50)).toBe('silent') // 2窓目
    expect(d.isSilent()).toBe(true)
  })

  it('S40-1: 音が戻ったらrecoveredを一度だけ返す(古い警告を打ち消せる)', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 20; i++) d.observe(10, 50)
    expect(d.observe(500, 50)).toBe('recovered')
    expect(d.observe(500, 50)).toBeNull()
    expect(d.isSilent()).toBe(false)
  })

  it('有声フレームでカウントがリセットされる(発火前の沈黙は持ち越さない)', () => {
    const d = new SilentInputDetector(120, 1000)
    for (let i = 0; i < 19; i++) d.observe(10, 50)
    expect(d.observe(500, 50)).toBeNull() // 未発火なのでrecoveredも出さない
    for (let i = 0; i < 19; i++) expect(d.observe(10, 50)).toBeNull()
    expect(d.observe(10, 50)).toBe('silent')
  })

  it('resetで無音判定を捨てる', () => {
    const d = new SilentInputDetector(120, 100)
    expect(d.observe(10, 100)).toBe('silent')
    d.reset()
    expect(d.isSilent()).toBe(false)
    expect(d.observe(10, 100)).toBe('silent')
  })
})
