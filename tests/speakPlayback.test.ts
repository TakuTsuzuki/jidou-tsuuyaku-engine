import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pcm16ToWav } from '@shared/wav'
import type { SpeakPlaybackPosition } from '@shared/playbackPosition'
import type { NinjaMicWriterDiagnosticsV1 } from '../src/main/audio/NinjaMicWriterDiagnostics'
import type { PlaybackTerminalFact } from '@shared/speechOutcome'
import type { NinjaMicWriteReceiptV2 } from '../src/main/audio/NinjaMicWriteReceiptV2'
import type { PcmWriteAdmission } from '../src/main/audio/pcmPlayer'
import { config } from '../src/main/config'
import {
  shouldAcceptSpeakChunk,
  SpeakPlayback,
  type SpeakPlayerHandlers
} from '../src/main/speak/playback'

/**
 * S33-4b: mainネイティブ再生の所有者(SpeakPlayback)。
 * プロセス実体(PcmPlayer)は注入フェイクで置き換え、
 * sink解決(S6-1: 仮想マイクのみ=CORE-3/AP-05)・保留チャンクのフラッシュ・
 * graceful drain→完了通知・barge-in即時停止・カウンタ(S14)を検証する。
 */

interface FakePlayer {
  session: 'speak-tts' | 'speak-stream'
  inputRate: number
  prerollMs?: number
  handlers: SpeakPlayerHandlers
  device: string | null
  written: Buffer[]
  ended: boolean
  aborted: boolean
  running: boolean
  start(device: string): void
  write(frame: ArrayBuffer | Buffer): PcmWriteAdmission
  end(): void
  abort(): void
  isRunning(): boolean
}

function makeHarness(opts: {
  devices?: Array<{ name: string; inputs: number; outputs: number }>
  retryMs?: number
  diagnostics?: Array<NinjaMicWriterDiagnosticsV1 | Promise<NinjaMicWriterDiagnosticsV1>>
} = {}): {
  playback: SpeakPlayback
  players: FakePlayer[]
  positions: SpeakPlaybackPosition[]
  onStreamDrained: ReturnType<typeof vi.fn>
  onTtsDone: ReturnType<typeof vi.fn>
  onMessage: ReturnType<typeof vi.fn>
  terminalFacts: PlaybackTerminalFact[]
  setDevices(devices: Array<{ name: string; inputs: number; outputs: number }>): void
} {
  const players: FakePlayer[] = []
  const positions: SpeakPlaybackPosition[] = []
  const onStreamDrained = vi.fn()
  const onTtsDone = vi.fn()
  const onMessage = vi.fn()
  const terminalFacts: PlaybackTerminalFact[] = []
  const diagnostics = [...(opts.diagnostics ?? [])]
  let devices = opts.devices ?? [
    { name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 },
    { name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
  ]
  const playback = new SpeakPlayback({
    createPlayer: (session, options, handlers) => {
      const player: FakePlayer = {
        session,
        inputRate: options.inputRate,
        prerollMs: options.prerollMs,
        handlers,
        device: null,
        written: [],
        ended: false,
        aborted: false,
        running: false,
        start(device: string) {
          this.device = device
          this.running = true
        },
        write(frame: ArrayBuffer | Buffer) {
          if (!this.running || this.ended) return { kind: 'closed' as const }
          this.written.push(Buffer.isBuffer(frame) ? Buffer.from(frame) : Buffer.from(frame))
          return { kind: 'admitted' as const, backpressured: false }
        },
        end() {
          this.ended = true
        },
        abort() {
          this.aborted = true
          this.running = false
        },
        isRunning() {
          return this.running
        }
      }
      players.push(player)
      return player
    },
    deviceStatus: async () => ({ devices, defaultInput: 'mic' }),
    virtualMicCandidates: ['NinjaMic 16ch', 'BlackHole 16ch'],
    onPosition: (p) => positions.push(p),
    onStreamDrained,
    onTtsDone,
    ...(opts.diagnostics ? {
      writerDiagnostics: async () => {
        const next = diagnostics.shift()
        if (!next) throw new Error('diagnostics fixture exhausted')
        return next
      }
    } : {}),
    onTerminalFact: (fact) => terminalFacts.push(fact),
    onMessage,
    retryMs: opts.retryMs ?? 5
  })
  return {
    playback,
    players,
    positions,
    onStreamDrained,
    onTtsDone,
    onMessage,
    terminalFacts,
    setDevices: (next) => {
      devices = next
    }
  }
}

const chunk = (fill = 1000, samples = 480): ArrayBuffer => {
  const pcm = new Int16Array(samples).fill(fill)
  return pcm.buffer as ArrayBuffer
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('S33-4b SpeakPlayback: ストリームレーン(realtime/live)', () => {
  it('最初のchunkでS6-1解決した仮想マイクへspeak-streamプレイヤーを起動し、解決待ちのchunkも順に流す', async () => {
    const h = makeHarness()
    const r1 = h.playback.pushStreamChunk(chunk(100))
    const r2 = h.playback.pushStreamChunk(chunk(200))
    expect(r1.accepted).toBe(true)
    expect(r1.routedToMeeting).toBe(false) // 解決前
    expect(r2.accepted).toBe(true)
    await flush()

    expect(h.players).toHaveLength(1)
    expect(h.players[0].session).toBe('speak-stream')
    expect(h.players[0].inputRate).toBe(24_000)
    expect(h.players[0].device).toBe('NinjaMic 16ch')
    expect(h.players[0].written).toHaveLength(2)
    expect(new Int16Array(h.players[0].written[0].buffer, h.players[0].written[0].byteOffset, 1)[0]).toBe(100)

    // 確立後は直接書き込み+routed=true
    const r3 = h.playback.pushStreamChunk(chunk(300))
    expect(r3.routedToMeeting).toBe(true)
    expect(h.players[0].written).toHaveLength(3)
  })

  it('C2: 逐次通訳の最長発話(録音上限の1.5倍)ぶんの訳音声が再生より速く届いても、途中を捨てず順序どおり流す', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk(1))
    await flush()
    const player = h.players[0]
    // 以後はヘルパーのリングが満杯で背圧を返し続ける(生成が再生より速い)
    let blocked = true
    const admit = player.write.bind(player)
    player.write = (frame) => (blocked ? { kind: 'backpressure' as const } : admit(frame))
    // 上限ちょうど(最後の1秒は背圧解除後に届く)
    const seconds = Math.ceil((config.speak.phaseTimeoutMs.recording * 1.5) / 1000) - 1
    for (let i = 0; i < seconds; i++) {
      expect(h.playback.pushStreamChunk(new Int16Array(24_000).fill(i + 2).buffer).accepted).toBe(true)
    }
    expect(h.terminalFacts.filter((fact) => fact.kind === 'undelivered')).toEqual([])
    expect(h.onMessage).not.toHaveBeenCalled()
    // 背圧が解けても、onWritableのflushより先に届いたchunkが保留分を追い越さない
    blocked = false
    h.playback.pushStreamChunk(new Int16Array(24_000).fill(9_999).buffer)
    player.handlers.onWritable()
    const fills = player.written.map((frame) => new Int16Array(frame.buffer, frame.byteOffset, 1)[0])
    expect(fills).toEqual([1, ...Array.from({ length: seconds }, (_, i) => i + 2), 9_999])
  })

  it('sink解決待ちqueueは有限で、上限超過chunkをeffect0+明示的undeliveredにする', () => {
    const h = makeHarness()
    const oversized = new Int16Array(24_000 * Math.ceil((config.speak.phaseTimeoutMs.recording * 1.5) / 1000) + 1).buffer
    const result = h.playback.pushStreamChunk(oversized)
    const repeated = h.playback.pushStreamChunk(oversized)
    expect(result).toEqual({ accepted: false, routedToMeeting: false, admission: 'backpressure' })
    expect(repeated).toEqual(result)
    expect(h.players).toHaveLength(0)
    expect(h.playback.counters().chunksOut).toBe(0)
    expect(h.terminalFacts).toEqual([
      { kind: 'undelivered', lastFact: 'none', reason: 'backpressure' },
      { kind: 'undelivered', lastFact: 'none', reason: 'backpressure' }
    ])
    expect(h.onMessage).toHaveBeenCalledOnce()
    expect(h.onMessage).toHaveBeenCalledWith(expect.stringContaining('上限'))
  })

  it('CORE-3/AP-05フェイルクローズ: 仮想マイク不在ではプレイヤーを一切起動しない(スピーカーへ出さない)', async () => {
    vi.useFakeTimers()
    const h = makeHarness({
      devices: [
        { name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 },
        { name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
      ]
    })
    const r = h.playback.pushStreamChunk(chunk())
    expect(r.accepted).toBe(true)
    await vi.advanceTimersByTimeAsync(20)

    expect(h.players).toHaveLength(0) // 既定出力へのフォールバック経路が存在しない
    expect(h.playback.counters().routed).toBe(false)
    // 経路不成立はrendererの⚠表示のためrouted:falseのpositionを流す
    expect(h.positions.some((p) => p.routed === false)).toBe(true)

    // S7-16(c): 途中から仮想マイクが現れたら再解決して経路を確立する
    h.setDevices([
      { name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 },
      { name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
    ])
    await vi.advanceTimersByTimeAsync(20)
    expect(h.players).toHaveLength(1)
    expect(h.players[0].device).toBe('NinjaMic 16ch')
  })

  it('endStream(false)=graceful drainでplayer.end→drained通知でonStreamDrained(speaking→idleの駆動源)', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk())
    await flush()

    h.playback.endStream(false)
    expect(h.players[0].ended).toBe(true)
    expect(h.players[0].aborted).toBe(false)
    expect(h.onStreamDrained).not.toHaveBeenCalled() // 排水完了前は通知しない

    h.players[0].handlers.onDrained({ playedFrames: 480 })
    expect(h.onStreamDrained).toHaveBeenCalledOnce()
  })

  it('graceful endは背圧で受付済みの末尾を順にflushしてからEOFにし、終了待ちの遅着を拒否する', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const h = makeHarness()
      h.playback.pushStreamChunk(chunk(100))
      await flush()
      const player = h.players[0]
      const originalWrite = player.write.bind(player)
      let credits = 0
      player.write = (frame) => {
        if (credits === 0) return { kind: 'backpressure' }
        credits--
        const result = originalWrite(frame)
        return result.kind === 'admitted' ? { ...result, backpressured: credits === 0 } : result
      }
      const end = vi.spyOn(player, 'end')
      expect(h.playback.pushStreamChunk(chunk(200)).accepted).toBe(true)
      expect(h.playback.pushStreamChunk(chunk(300)).accepted).toBe(true)
      h.playback.endStream(false)
      expect(end).not.toHaveBeenCalled()
      now.mockReturnValue(11_000)
      expect(h.playback.pushStreamChunk(chunk(999)).accepted).toBe(false)
      credits = 1
      player.handlers.onWritable()
      expect(end).not.toHaveBeenCalled()
      credits = 1
      player.handlers.onWritable()
      expect(end).toHaveBeenCalledOnce()
      player.handlers.onWritable()
      expect(end).toHaveBeenCalledOnce()
      expect(player.written.map((bytes) => bytes.readInt16LE(0))).toEqual([100, 200, 300])
      expect(h.onStreamDrained).not.toHaveBeenCalled()
      player.handlers.onDrained({ playedFrames: 1_440 })
      expect(h.onStreamDrained).toHaveBeenCalledOnce()
      expect(h.terminalFacts).toEqual([expect.objectContaining({ kind: 'playback-completed' })])
    } finally { now.mockRestore() }
  })

  it.each(['abort', 'exit'] as const)('graceful待ち中の%sは保留音声を終端し、旧writable/drainedが次世代へ混入しない', async (terminal) => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      const h = makeHarness()
      h.playback.pushStreamChunk(chunk(100))
      await flush()
      const old = h.players[0]
      old.write = () => ({ kind: 'backpressure' })
      expect(h.playback.pushStreamChunk(chunk(200)).accepted).toBe(true)
      h.playback.endStream(false)
      if (terminal === 'abort') h.playback.endStream(true)
      else old.handlers.onExit({ reason: 'producer failed' })
      expect(h.terminalFacts.at(-1)?.kind).toBe(terminal === 'abort' ? 'cancelled' : 'failed')
      const doneBefore = h.onStreamDrained.mock.calls.length
      now.mockReturnValue(10_501)
      expect(h.playback.pushStreamChunk(chunk(300)).accepted).toBe(true)
      await flush()
      expect(h.players).toHaveLength(2)
      old.handlers.onWritable()
      old.handlers.onDrained({ playedFrames: 480 })
      expect(h.players[1].written.map((bytes) => bytes.readInt16LE(0))).toEqual([300])
      expect(h.players[1].ended).toBe(false)
      expect(h.onStreamDrained).toHaveBeenCalledTimes(doneBefore)
      h.playback.endStream(true)
    } finally { now.mockRestore() }
  })

  it('プレイヤー未起動でのendStream(false)は即時に完了扱い(音声未送出セッションのidle復帰)', async () => {
    const h = makeHarness()
    h.playback.endStream(false)
    await flush()
    expect(h.onStreamDrained).toHaveBeenCalledOnce()
  })

  it('sink解決中のgraceful end: 確立後に保留chunkを流しきってから終端する(高速確定の取りこぼし防止)', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk(123))
    h.playback.endStream(false) // deviceStatus解決前(旧rendererのiniting.then(finish)相当)
    expect(h.onStreamDrained).not.toHaveBeenCalled()
    await flush()

    expect(h.players).toHaveLength(1)
    expect(h.players[0].written).toHaveLength(1)
    expect(h.players[0].ended).toBe(true)
    h.players[0].handlers.onDrained({ playedFrames: 480 })
    expect(h.onStreamDrained).toHaveBeenCalledOnce()
  })

  it('sink解決中のgraceful endで仮想マイク不在なら送出不能として即時完了(speaking固着=R10防止)', async () => {
    const h = makeHarness({ devices: [{ name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 }] })
    h.playback.pushStreamChunk(chunk())
    h.playback.endStream(false)
    await flush()
    expect(h.players).toHaveLength(0)
    expect(h.onStreamDrained).toHaveBeenCalledOnce()
  })

  it('endStream(true)=barge-inで即時abortし、直後500msの遅延chunkは破棄する(孤児プレイヤー防止)', async () => {
    const h = makeHarness()
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    h.playback.pushStreamChunk(chunk())
    await flush()

    h.playback.endStream(true)
    expect(h.players[0].aborted).toBe(true)
    expect(h.onStreamDrained).not.toHaveBeenCalled() // abortは完了通知しない(renderer時代と同じ)

    now.mockReturnValue(10_400)
    expect(h.playback.pushStreamChunk(chunk()).accepted).toBe(false)
    now.mockReturnValue(10_501)
    expect(h.playback.pushStreamChunk(chunk()).accepted).toBe(true)
    now.mockRestore()
  })

  it('S14: 受領チャンク数・排水フレーム・underrun/rebufferをcountersへ集計しpositionを転送する', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk(500))
    h.playback.pushStreamChunk(chunk(1500))
    await flush()

    h.players[0].handlers.onPosition({ playedFrames: 960, playing: true, underruns: 2, rebuffers: 1 })
    const counters = h.playback.counters()
    expect(counters.chunksOut).toBe(2)
    expect(counters.playedFrames).toBe(960)
    expect(counters.underruns).toBe(2)
    expect(counters.rebuffers).toBe(1)
    expect(counters.pushPeak).toBeCloseTo(1500 / 32768, 5)
    expect(counters.routed).toBe(true)

    expect(h.positions.at(-1)).toMatchObject({
      playedBytes: 1_920,
      playing: true,
      routed: true
    })
  })

  it('プレイヤー異常終了(クラッシュ)はrouted=falseへ倒し、区間中なら再解決して張り替える', async () => {
    vi.useFakeTimers()
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk())
    await vi.advanceTimersByTimeAsync(1)
    expect(h.players).toHaveLength(1)

    h.players[0].running = false
    h.players[0].handlers.onExit({ reason: 'exit code 1' })
    expect(h.playback.counters().routed).toBe(false)
    await vi.advanceTimersByTimeAsync(20)
    expect(h.players).toHaveLength(2) // 再spawn
    expect(h.players[1].device).toBe('NinjaMic 16ch')
  })

  it('drain待ち中の異常終了でもonStreamDrainedを届ける(speaking固着=R10の防止)', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk())
    await flush()
    h.playback.endStream(false)

    h.players[0].running = false
    h.players[0].handlers.onExit({ reason: 'signal SIGKILL' })
    expect(h.onStreamDrained).toHaveBeenCalledOnce()
  })
})

describe('S33-4b SpeakPlayback: TTSレーン(逐次通訳ローカル/直接発話)', () => {
  it('P23: exact nmwr/v2 correlationをpayload単位のNinjaMic committed terminalとして公開する', async () => {
    const h = makeHarness()
    await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(160), 16_000)))
    const receipt: NinjaMicWriteReceiptV2 = {
      abiVersion: 2, byteSize: 112, ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: 3n, routeSequence: 4n, descriptorSequence: 5n,
      descriptorStartFrameCursor: 100n, descriptorEndFrameCursor: 580n,
      observedCommittedFrameCounter: 580n, payloadByteCount: 320n,
      payloadSha256: 'ab'.repeat(32)
    }
    h.players[0].handlers.onDrained({
      playedFrames: 160,
      ninjaMicWrite: { kind: 'payload-committed', receipt }
    })

    expect(h.terminalFacts).toEqual([{
      kind: 'ninjamic-payload-committed', playbackGeneration: 1, playedFrames: 160,
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      helperGeneration: '3', routeSequence: '4', descriptorSequence: '5',
      descriptorStartFrameCursor: '100', descriptorEndFrameCursor: '580',
      observedCommittedFrameCounter: '580', payloadByteCount: '320',
      payloadSha256: 'ab'.repeat(32), confirmation: 'nmwr-v2-exact'
    }])
    expect(h.onTtsDone).toHaveBeenCalledOnce()
  })

  it('P22/P23: nmws/v1 before/after counterは同一writer進行のみを示しpayload commitには昇格しない', async () => {
    const diag = (counter: bigint): NinjaMicWriterDiagnosticsV1 => ({
      abiVersion: 1, byteSize: 32, phase: 'Owned', ownerClientId: 7,
      ownerGeneration: 9, ownerProcessId: 1234, committedFrameCounter: counter
    })
    const h = makeHarness({ diagnostics: [diag(100n), diag(1_700n)] })
    await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(1_600), 16_000)))
    h.players[0].handlers.onDrained({ playedFrames: 1_600 })
    await flush()

    expect(h.terminalFacts).toEqual([{
      kind: 'driver-progress-observed', playbackGeneration: 1, playedFrames: 1_600,
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      committedFrameCounterBefore: '100', committedFrameCounterAfter: '1700',
      committedFramesObserved: '1600', confirmation: 'payload-uncorrelated'
    }])
    expect(h.onTtsDone).toHaveBeenCalledOnce()
  })

  it('P22 false-green control: diagnostics consumerを除くとplayback-completed止まりでNinjaMic commitを主張しない', async () => {
    const h = makeHarness()
    await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(160), 16_000)))
    h.players[0].handlers.onDrained({ playedFrames: 160 })
    expect(h.terminalFacts).toEqual([{
      kind: 'playback-completed', playbackGeneration: 1, playedFrames: 160,
      routeProof: 'diagnostics-unavailable'
    }])
    expect(h.terminalFacts.some((fact) => fact.kind === 'driver-progress-observed')).toBe(false)
  })

  it('WAVを解析してspeak-ttsプレイヤー(WAVレート・preroll 0)で再生し、drainedでonTtsDone', async () => {
    const h = makeHarness()
    const pcm = new Int16Array(1_600).fill(2_000)
    const result = await h.playback.playTts(Buffer.from(pcm16ToWav(pcm, 16_000)))

    expect(result.routedToMeeting).toBe(true)
    const tts = h.players.find((p) => p.session === 'speak-tts')!
    expect(tts.inputRate).toBe(16_000)
    expect(tts.prerollMs).toBe(0)
    expect(tts.device).toBe('NinjaMic 16ch')
    expect(Buffer.concat(tts.written).byteLength).toBe(3_200)
    expect(tts.ended).toBe(true)
    expect(h.onTtsDone).not.toHaveBeenCalled()

    tts.handlers.onDrained({ playedFrames: 1_600 })
    expect(h.onTtsDone).toHaveBeenCalledOnce()
  })

  it('フェイルクローズ: 仮想マイク不在はプレイヤーを起動せず即完了(routed=false。speaking固着させない)', async () => {
    const h = makeHarness({ devices: [{ name: 'MacBook Pro Speakers', inputs: 0, outputs: 1 }] })
    const result = await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(160), 16_000)))
    await flush()

    expect(result.routedToMeeting).toBe(false)
    expect(h.players).toHaveLength(0)
    expect(h.onTtsDone).toHaveBeenCalledOnce()
    expect(h.positions.some((p) => p.routed === false)).toBe(true)
  })

  it('壊れたWAV(非PCM16)はヘルパーへ流さず即完了+通知する', async () => {
    const h = makeHarness()
    const result = await h.playback.playTts(Buffer.from('not a wav'))
    await flush()

    expect(result.routedToMeeting).toBe(false)
    expect(h.players).toHaveLength(0)
    expect(h.onTtsDone).toHaveBeenCalledOnce()
    expect(h.onMessage).toHaveBeenCalled()
  })

  it('異常終了でもonTtsDoneを一度だけ届ける(speaking固着=R10の防止)', async () => {
    const h = makeHarness()
    await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(160), 16_000)))
    const tts = h.players[0]

    tts.running = false
    tts.handlers.onExit({ reason: 'exit code 1' })
    expect(h.onTtsDone).toHaveBeenCalledOnce()
    tts.handlers.onDrained({ playedFrames: 0 })
    expect(h.onTtsDone).toHaveBeenCalledOnce() // 二重通知しない
  })

  it('abortAll(barge-in)はTTS・ストリーム両レーンを即時停止し、完了通知を出さない', async () => {
    const h = makeHarness()
    await h.playback.playTts(Buffer.from(pcm16ToWav(new Int16Array(160), 16_000)))
    h.playback.pushStreamChunk(chunk())
    await flush()

    h.playback.abortAll()
    const tts = h.players.find((p) => p.session === 'speak-tts')!
    const stream = h.players.find((p) => p.session === 'speak-stream')!
    expect(tts.aborted).toBe(true)
    expect(stream.aborted).toBe(true)
    expect(h.onTtsDone).not.toHaveBeenCalled()
    expect(h.onStreamDrained).not.toHaveBeenCalled()
  })
})

describe('S33-4b shouldAcceptSpeakChunk(done直後の遅延chunk破棄。旧rendererから移設)', () => {
  it('done後guardMs未満は破棄、以降は受け付ける', () => {
    expect(shouldAcceptSpeakChunk(null, 1_000)).toBe(true)
    expect(shouldAcceptSpeakChunk(1_000, 1_499)).toBe(false)
    expect(shouldAcceptSpeakChunk(1_000, 1_500)).toBe(true)
  })
})

describe('S43/S52 再生完了の診断待ちも発話の所有権に従う', () => {
  const diag = (counter: bigint): NinjaMicWriterDiagnosticsV1 => ({
    abiVersion: 1, byteSize: 32, phase: 'Owned', ownerClientId: 7,
    ownerGeneration: 9, ownerProcessId: 1234, committedFrameCounter: counter
  })
  it.each(['tts', 'stream'] as const)('%s: 旧診断の完了は取消後の新しい再生を終了させない', async (lane) => {
    let resolve!: (value: NinjaMicWriterDiagnosticsV1) => void
    const old = new Promise<NinjaMicWriterDiagnosticsV1>(done => { resolve = done })
    const h = makeHarness({ diagnostics: [diag(0n), old, diag(100n), diag(200n)] })
    const wav = Buffer.from(pcm16ToWav(new Int16Array(160), 16_000))
    if (lane === 'tts') await h.playback.playTts(wav)
    else { h.playback.pushStreamChunk(chunk()); await flush(); h.playback.endStream(false) }
    h.players[0].handlers.onDrained({ playedFrames: 160 })
    h.playback.abortAll()
    await h.playback.playTts(wav)
    const before = h.terminalFacts.length
    resolve(diag(50n))
    await flush()
    expect(h.terminalFacts).toHaveLength(before)
    expect(h.onTtsDone).not.toHaveBeenCalled()
    expect(h.onStreamDrained).not.toHaveBeenCalled()
    h.players[1].handlers.onDrained({ playedFrames: 160 })
    await flush()
    expect(h.onTtsDone).toHaveBeenCalledOnce()
    h.playback.abortAll()
  })
  it('プレイヤー不在時の遅延完了もcancelで失効する', async () => {
    const h = makeHarness()
    h.playback.endStream(false)
    h.playback.abortAll()
    await flush()
    expect(h.onStreamDrained).not.toHaveBeenCalled()
  })
})

describe('Astra V4/S33-4b: liveの保留上限は逐次と分ける', () => {
  it('liveは30秒で上限となり、超過を黙って捨てない', async () => {
    const h = makeHarness()
    h.playback.pushStreamChunk(chunk(1), 'live')
    await flush()
    h.players[0].write = () => ({ kind: 'backpressure' })
    expect(h.playback.pushStreamChunk(new Int16Array(24_000 * 30).buffer, 'live').accepted).toBe(true)
    expect(h.playback.pushStreamChunk(chunk(2), 'live').accepted).toBe(false)
    expect(h.terminalFacts.at(-1)).toEqual({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
    expect(h.onMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('上限'))
    h.playback.abortAll()
  })
})
