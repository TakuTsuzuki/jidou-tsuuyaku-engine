import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  encodeTapFrame,
  endSpeakStream,
  PcmStreamRing,
  pushSpeakChunk,
  resampleLinear,
  setSpeakStreamCallbacks,
  shouldAcceptSpeakChunk
} from '../src/renderer/src/audio/speakStream'
import { findBlackhole16, playTts } from '../src/renderer/src/audio/playback'

describe('resampleLinear (S8-4改2)', () => {
  it('24kHz→48kHzでサンプル数がレート比になる', () => {
    expect(resampleLinear(new Float32Array(240), 24_000, 48_000)).toHaveLength(480)
  })

  it('定常値を保存する', () => {
    const output = resampleLinear(Float32Array.from({ length: 12 }, () => 0.375), 24_000, 44_100)
    expect(Array.from(output).every((sample) => Math.abs(sample - 0.375) < 1e-6)).toBe(true)
  })

  it('単調ランプを線形補間し、単調性を崩さない', () => {
    const output = resampleLinear(Float32Array.from([0, 1, 2, 3]), 24_000, 48_000)
    expect(Array.from(output)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3])
    for (let i = 1; i < output.length; i++) expect(output[i]).toBeGreaterThanOrEqual(output[i - 1])
  })
})

describe('PcmStreamRing (S8-4改2)', () => {
  it.each([
    {
      name: 'プリロール未満では無音を出し、データを消費しない',
      preroll: 4,
      chunks: [[1, 2, 3]],
      pulls: [
        { frames: 2, output: [0, 0], buffered: 3, started: false }
      ]
    },
    {
      name: 'プリロール到達後はpush順を保って連続出力する',
      preroll: 4,
      chunks: [[1, 2], [3, 4, 5]],
      pulls: [
        { frames: 3, output: [1, 2, 3], buffered: 2, started: true },
        { frames: 2, output: [4, 5], buffered: 0, started: true }
      ]
    },
    {
      name: '開始後の枯渇は無音で埋め、新着データを再プリロールなしで出す',
      preroll: 2,
      chunks: [[1, 2, 3]],
      pulls: [
        { frames: 5, output: [1, 2, 3, 0, 0], buffered: 0, started: true },
        { push: [4], frames: 3, output: [4, 0, 0], buffered: 0, started: true }
      ]
    }
  ])('$name', ({ preroll, chunks, pulls }) => {
    const ring = new PcmStreamRing(16, preroll)
    for (const chunk of chunks) ring.push(Float32Array.from(chunk))

    for (const step of pulls) {
      if (step.push) ring.push(Float32Array.from(step.push))
      expect(Array.from(ring.pull(step.frames))).toEqual(step.output)
      expect(ring.bufferedSamples).toBe(step.buffered)
      expect(ring.started).toBe(step.started)
    }
  })

  it('リングとプリロールを出力レート基準で扱う', () => {
    const ring = new PcmStreamRing(16, 4, 24_000, 48_000)
    ring.push(Float32Array.from([1, 2]))

    expect(ring.bufferedSamples).toBe(4)
    expect(Array.from(ring.pull(4))).toEqual([1, 1.5, 2, 2])
    expect(ring.started).toBe(true)
  })
})

describe('encodeTapFrame (S9-6拡張v3: 注入AI枝のデバッグ録音)', () => {
  it('コンテキストレートのFloat32を16k PCM16へ変換する(時間長を保つ)', () => {
    const input = new Float32Array(4800) // 48kHzの100ms
    input.fill(0.5)
    const buf = encodeTapFrame(input, 48_000)
    const out = new Int16Array(buf)
    expect(out.length).toBe(1600) // 16kHzの100ms
    expect(out[100]).toBe(Math.round(0.5 * 32767))
  })

  it('±1を超える値はクリップし、無音(パディング)は0のまま保存される', () => {
    const input = new Float32Array([2, -2, 0, 0.25])
    const out = new Int16Array(encodeTapFrame(input, 16_000))
    expect(out[0]).toBe(32767)
    expect(out[1]).toBe(-32767)
    expect(out[2]).toBe(0)
  })
})

describe('shouldAcceptSpeakChunk (S8-4改2)', () => {
  it('done直後500msの遅延チャンクを捨て、その後の新セッションは受け入れる', () => {
    expect(shouldAcceptSpeakChunk(null, 10_000)).toBe(true)
    expect(shouldAcceptSpeakChunk(10_000, 10_499)).toBe(false)
    expect(shouldAcceptSpeakChunk(10_000, 10_500)).toBe(true)
  })
})

describe('BlackHole出力解決とTTS再生 (S8-4改3)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('出力ラベルが全て空なら一時マイク許可後に再列挙し、トラックを停止する', async () => {
    const stop = vi.fn()
    const enumerateDevices = vi
      .fn()
      .mockResolvedValueOnce([
        { kind: 'audiooutput', label: '', deviceId: 'hidden-output' }
      ])
      .mockResolvedValueOnce([
        { kind: 'audiooutput', label: 'BlackHole 16ch', deviceId: 'bh16' }
      ])
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] })
    vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices, getUserMedia } })

    await expect(findBlackhole16()).resolves.toBe('bh16')
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(stop).toHaveBeenCalledOnce()
    expect(enumerateDevices).toHaveBeenCalledTimes(2)
  })

  it('BH16がなければAudioを生成せず、非同期に完了通知して経路失敗を返す', async () => {
    const AudioMock = vi.fn()
    const createObjectURL = vi.fn()
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'audiooutput', label: 'Built-in Output', deviceId: 'speaker' }
        ])
      }
    })
    vi.stubGlobal('Audio', AudioMock)
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL: vi.fn() })
    let synchronous = true
    const onEnded = vi.fn(() => expect(synchronous).toBe(false))

    const resultPromise = playTts(new ArrayBuffer(4), onEnded)
    synchronous = false

    await expect(resultPromise).resolves.toEqual({ routedToMeeting: false })
    expect(onEnded).toHaveBeenCalledOnce()
    expect(AudioMock).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('BH16があればモニタを作らず、その1出力だけを再生する', async () => {
    const instances: Array<{
      setSinkId: ReturnType<typeof vi.fn>
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
      onended: (() => void) | null
      src: string
    }> = []
    class AudioMock {
      setSinkId = vi.fn().mockResolvedValue(undefined)
      play = vi.fn().mockResolvedValue(undefined)
      pause = vi.fn()
      onended: (() => void) | null = null
      src: string

      constructor(src: string) {
        this.src = src
        instances.push(this)
      }
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'audiooutput', label: 'BlackHole 16ch', deviceId: 'bh16' }
        ])
      }
    })
    vi.stubGlobal('Audio', AudioMock)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn().mockReturnValue('blob:tts'),
      revokeObjectURL: vi.fn()
    })

    await expect(playTts(new ArrayBuffer(4), vi.fn())).resolves.toEqual({
      routedToMeeting: true
    })
    expect(instances).toHaveLength(1)
    expect(instances[0].setSinkId).toHaveBeenCalledWith('bh16')
    expect(instances[0].play).toHaveBeenCalledOnce()
    instances[0].onended?.()
  })
})

describe('Realtime出力終端 (S8-4改3/S8-5 v2)', () => {
  afterEach(() => {
    endSpeakStream(true)
    setSpeakStreamCallbacks({})
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('BH16未解決時は最終段をmuteし、abortでは通知せずgraceful drainだけ通知する', async () => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const gains: Array<{
      gain: { value: number }
      connect: ReturnType<typeof vi.fn>
      disconnect: ReturnType<typeof vi.fn>
    }> = []
    class GainMock {
      gain = { value: 1 }
      connect = vi.fn((target: unknown) => target)
      disconnect = vi.fn()

      constructor() {
        gains.push(this)
      }
    }
    class WorkletNodeMock {
      connect = vi.fn((target: unknown) => target)
      disconnect = vi.fn()
      port = {
        onmessage: null as ((event: { data: { type: string } }) => void) | null,
        postMessage: vi.fn((message: { type: string }) => {
          if (message.type === 'end') {
            queueMicrotask(() => this.port.onmessage?.({ data: { type: 'drained' } }))
          }
        })
      }
    }
    class AudioContextMock {
      sampleRate = 48_000
      state = 'running'
      destination = {}
      audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) }
      createGain = vi.fn(() => new GainMock())
      setSinkId = vi.fn().mockResolvedValue(undefined)
      close = vi.fn().mockResolvedValue(undefined)
      resume = vi.fn().mockResolvedValue(undefined)
    }
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'audiooutput', label: 'Built-in Output', deviceId: 'speaker' }
        ])
      }
    })
    vi.stubGlobal('AudioContext', AudioContextMock)
    vi.stubGlobal('AudioWorkletNode', WorkletNodeMock)
    const onDrained = vi.fn()
    setSpeakStreamCallbacks({ onDrained })

    await expect(pushSpeakChunk(new Int16Array([100]).buffer)).resolves.toEqual({
      accepted: true, // 投入自体は行う(muteで消音)。破棄(accepted:false)と区別する
      routedToMeeting: false
    })
    expect(gains.some((gain) => gain.gain.value === 0)).toBe(true)
    endSpeakStream(true)
    await Promise.resolve()
    expect(onDrained).not.toHaveBeenCalled()

    now += 501
    await pushSpeakChunk(new Int16Array([100]).buffer)
    endSpeakStream(false)
    await Promise.resolve()
    expect(onDrained).toHaveBeenCalledOnce()
  })
})

// T24: ミックス音量のクランプ(0〜1・不正値は1)
import { clampGain } from '../src/renderer/src/audio/speakStream'

describe('T24 clampGain: ミックス音量の正規化', () => {
  it('0〜1に収める', () => {
    expect(clampGain(0.25)).toBe(0.25)
    expect(clampGain(-1)).toBe(0)
    expect(clampGain(2)).toBe(1)
  })
  it('NaN等の不正値は1(音が消える事故を防ぐ)', () => {
    expect(clampGain(Number.NaN)).toBe(1)
  })
})

// S8-4改3: フレーズ再プリロール(バースト到着のジッタでフレーズ途中が欠けない)
describe('PcmStreamRing 再プリロール (S8-4改3)', () => {
  const fill = (n: number): Float32Array => new Float32Array(n).fill(0.5)

  it('短い欠落はアンダーランとして数え、再生は継続する', () => {
    const ring = new PcmStreamRing(64, 4, 24_000, 24_000, 4, 8)
    ring.push(fill(6))
    expect(Array.from(ring.pull(6))).toEqual(Array.from(fill(6))) // 開始
    ring.pull(4) // 欠落4サンプル(< rebufferAfter 8)
    ring.push(fill(4))
    const resumed = ring.pull(4)
    expect(Array.from(resumed)).toEqual(Array.from(fill(4))) // 即時再開
    expect(ring.underruns).toBe(1)
    expect(ring.rebuffers).toBe(0)
  })

  it('欠落がrebufferAfterに達したらフレーズ終端とみなし、次はrePreroll分溜まるまで無音', () => {
    const ring = new PcmStreamRing(64, 4, 24_000, 24_000, 6, 8)
    ring.push(fill(4))
    ring.pull(4) // 開始してフレーズ1を消費
    ring.pull(8) // 8サンプル連続欠落 → rebuffer
    expect(ring.rebuffers).toBe(1)
    ring.push(fill(4)) // rePreroll(6)未満
    expect(Array.from(ring.pull(4))).toEqual([0, 0, 0, 0]) // まだ溜め中
    ring.push(fill(2)) // 合計6 → rePreroll到達
    expect(Array.from(ring.pull(6))).toEqual(Array.from(fill(6))) // フレーズ2を連続再生
    expect(ring.underruns).toBe(0)
  })

  it('rebufferAfter未指定なら従来挙動(再プリロールしない)', () => {
    const ring = new PcmStreamRing(64, 4)
    ring.push(fill(4))
    ring.pull(4)
    ring.pull(50)
    ring.push(fill(2))
    expect(Array.from(ring.pull(2))).toEqual(Array.from(fill(2))) // 即時再生(旧挙動)
    expect(ring.rebuffers).toBe(0)
  })
})

// S15-1/S15-3: 再生位置とアクティビティ(ダッキング駆動源)のworkletミラー検証
import { PcmStreamRing as RingForPosition } from '../src/renderer/src/audio/speakStream'
import { describe as describePos, expect as expectPos, it as itPos } from 'vitest'

describePos('S15-1/S15-3: 再生位置報告とアクティビティ(worklet規則のミラー)', () => {
  const make = (): RingForPosition =>
    new RingForPosition(1000, 0, 24000, 24000, 0, Number.POSITIVE_INFINITY, 100)

  itPos('playedSamplesは実出力ぶんだけ単調増加し、パディングでは増えない', () => {
    const ring = make()
    ring.push(new Float32Array(200).fill(0.5))
    ring.pull(128)
    expectPos(ring.playedSamples).toBe(128)
    ring.pull(128) // 残72+パディング56
    expectPos(ring.playedSamples).toBe(200)
    ring.pull(128) // 空(全パディング)
    expectPos(ring.playedSamples).toBe(200)
  })

  itPos('実出力でplaying=ON、hangover(100サンプル)超の無出力でOFF、遷移が計数される', () => {
    const ring = make()
    ring.push(new Float32Array(128).fill(0.5))
    ring.pull(128)
    expectPos(ring.playing).toBe(true)
    expectPos(ring.activityTransitions).toBe(1)

    ring.pull(64) // 無出力64 < hangover 100 → まだON
    expectPos(ring.playing).toBe(true)
    ring.pull(64) // 累計128 >= 100 → OFF
    expectPos(ring.playing).toBe(false)
    expectPos(ring.activityTransitions).toBe(2)

    ring.push(new Float32Array(64).fill(0.5))
    ring.pull(64) // 再開 → ON
    expectPos(ring.playing).toBe(true)
    expectPos(ring.activityTransitions).toBe(3)
  })

  itPos('短い欠落(hangover未満)ではOFFにならない(ダッキングのばたつき防止)', () => {
    const ring = make()
    ring.push(new Float32Array(128).fill(0.5))
    ring.pull(128)
    ring.pull(32) // 欠落32
    ring.push(new Float32Array(64).fill(0.5))
    ring.pull(64)
    expectPos(ring.playing).toBe(true)
    expectPos(ring.activityTransitions).toBe(1) // ON→(維持)→ONのまま
  })
})

// S8-14(v3): 適応再プリロール(枯渇の連続で拡大、静穏で基本値へ)
import { PcmStreamRing as RingV3 } from '../src/renderer/src/audio/speakStream'
import { describe as dV3, expect as eV3, it as iV3 } from 'vitest'

dV3('S8-14(v3): 適応再プリロール', () => {
  // capacity 10000, preroll 100, rate同一, rePreroll 100, rebufferAfter 50,
  // hangoverなし, rePrerollMax 400, escalateWindow 2000サンプル
  const make = (): RingV3 =>
    new RingV3(10000, 100, 24000, 24000, 100, 50, Number.POSITIVE_INFINITY, 400, 2000)

  const drainOnce = (ring: RingV3): void => {
    // 拡大後のプリロール(最大400)でも必ず再生開始できる量を積む
    ring.push(new Float32Array(500).fill(0.5))
    while (ring.bufferedSamples > 0) ring.pull(60)
    ring.pull(60) // 枯渇50サンプル超→rebuffer
  }

  iV3('枯渇がescalate窓内に連続すると再プリロールが2倍ずつ拡大し上限で止まる', () => {
    const ring = make()
    drainOnce(ring) // 1回目: 次回prerollは基本100(前回枯渇なし)
    eV3(ring.currentPrerollSamples).toBe(100)
    drainOnce(ring) // 2回目: 窓内連続→200
    eV3(ring.currentPrerollSamples).toBe(200)
    drainOnce(ring) // 3回目: →400(上限)
    eV3(ring.currentPrerollSamples).toBe(400)
    drainOnce(ring) // 4回目: 上限で頭打ち
    eV3(ring.currentPrerollSamples).toBe(400)
  })

  iV3('静かな期間(escalate窓超)を挟むと基本値へ戻る(文間の速い再開)', () => {
    const ring = make()
    drainOnce(ring)
    drainOnce(ring)
    eV3(ring.currentPrerollSamples).toBe(200)
    // 2000サンプル超のパディング再生(音なし=文間)を経過させる
    for (let i = 0; i < 40; i++) ring.pull(60)
    drainOnce(ring)
    eV3(ring.currentPrerollSamples).toBe(100) // 基本値へリセット
  })
})
