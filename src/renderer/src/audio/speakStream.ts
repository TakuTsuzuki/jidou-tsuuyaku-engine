/**
 * S8-4改2/S8-7: Realtime通訳音声(24kHz PCM16)を仮想マイクのネイティブレートへ
 * AudioWorklet内でリサンプルし、同時通訳時は実マイクの原声もミックスする。
 */

import {
  SPEAK_DECLICK_RAMP_MS,
  SPEAK_DUCK_HANGOVER_MS,
  SPEAK_REALTIME_PREROLL_MS,
  SPEAK_REALTIME_REPREROLL_MS,
  SPEAK_REBUFFER_AFTER_MS,
  SPEAK_REPREROLL_ESCALATE_WINDOW_MS,
  SPEAK_REPREROLL_MAX_MS
} from '@shared/micRouting'
import { findVirtualMic } from './playback'


const INPUT_SAMPLE_RATE = 24_000
const RING_CAPACITY_SECONDS = 30
const DONE_CHUNK_GUARD_MS = 500

/** 入出力の時間長を保つ線形補間リサンプル。 */
export function resampleLinear(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0) {
    throw new RangeError('inputRate must be positive')
  }
  if (!Number.isFinite(outputRate) || outputRate <= 0) {
    throw new RangeError('outputRate must be positive')
  }
  if (input.length === 0) return new Float32Array()
  if (inputRate === outputRate) return input.slice()

  const outputLength = Math.max(1, Math.round((input.length * outputRate) / inputRate))
  const output = new Float32Array(outputLength)
  const sourceStep = inputRate / outputRate
  for (let i = 0; i < outputLength; i++) {
    const position = i * sourceStep
    const left = Math.min(input.length - 1, Math.floor(position))
    const right = Math.min(input.length - 1, left + 1)
    const fraction = position - left
    output[i] = input[left] + (input[right] - input[left]) * fraction
  }
  return output
}

/**
 * S9-6拡張v3: workletタップ(コンテキストレート・Float32)をデバッグ録音用の
 * PCM16/16kフレームへ変換する。dbg-tx-ai WAVの入力形式(他のdbg録音と同一)
 */
export function encodeTapFrame(samples: Float32Array, inputRate: number): ArrayBuffer {
  const resampled = resampleLinear(samples, inputRate, 16_000)
  const out = new Int16Array(resampled.length)
  for (let i = 0; i < resampled.length; i++) {
    const v = Math.max(-1, Math.min(1, resampled[i]))
    out[i] = Math.round(v * 32767)
  }
  return out.buffer
}

/** done後の遅延チャンクが孤児プレイヤーを作らないための純関数。 */
export function shouldAcceptSpeakChunk(
  lastDoneAt: number | null,
  now: number,
  guardMs = DONE_CHUNK_GUARD_MS
): boolean {
  return lastDoneAt === null || now - lastDoneAt >= guardMs
}

/**
 * AudioWorkletと同じresample/push/pull規則を副作用なしで検証する循環バッファ。
 * capacity/prerollは出力レート基準のサンプル数。
 */
export class PcmStreamRing {
  private readonly samples: Float32Array
  private readIndex = 0
  private writeIndex = 0
  private size = 0
  private hasStarted: boolean
  /** S8-4改3: 現在待機中のプリロール量(初回=prerollSamples、フレーズ間=rePrerollSamples) */
  private currentPreroll: number
  private emptyRunSamples = 0
  /** 再プリロールに至らなかった短い欠落(=フレーズ途中のアンダーラン)回数 */
  underruns = 0
  /** フレーズ終端とみなして再プリロール待機へ入った回数 */
  rebuffers = 0
  /** S15-1: 実際に出力した非パディングサンプル累計(再生位置。単調増加) */
  playedSamples = 0
  /** S15-3: hangover付きの実出力アクティビティ(ダッキングの駆動源のミラー) */
  playing = false
  /** アクティビティ遷移回数(E2E/統計) */
  activityTransitions = 0
  private inactiveRunSamples = 0

  /** S8-14(v3): 適応再プリロールの状態(workletミラー) */
  private outputClock = 0
  private lastRebufferAt = Number.NEGATIVE_INFINITY

  /** S8-17: 連続位相リサンプルの持ち越し状態(前チャンク末尾サンプル+小数位置) */
  private resamplePrev = 0
  private hasResamplePrev = false
  private resamplePos = 0
  /** S8-17: ギャップ復帰時にランプアップを予約(rebuffer復帰用) */
  private pendingFadeIn = false

  constructor(
    readonly capacitySamples: number,
    readonly prerollSamples: number,
    readonly inputRate = INPUT_SAMPLE_RATE,
    readonly outputRate = inputRate,
    readonly rePrerollSamples = prerollSamples,
    readonly rebufferAfterSamples = Number.POSITIVE_INFINITY,
    readonly activityHangoverSamples = Number.POSITIVE_INFINITY,
    readonly rePrerollMaxSamples = rePrerollSamples,
    readonly escalateWindowSamples = Number.POSITIVE_INFINITY,
    /** S8-17: 途切れ境界のフェード長(出力レート基準サンプル。0=無効) */
    readonly declickRampSamples = 0
  ) {
    if (!Number.isInteger(capacitySamples) || capacitySamples <= 0) {
      throw new RangeError('capacitySamples must be a positive integer')
    }
    if (
      !Number.isInteger(prerollSamples) ||
      prerollSamples < 0 ||
      prerollSamples > capacitySamples
    ) {
      throw new RangeError('prerollSamples must be between 0 and capacitySamples')
    }
    if (!Number.isFinite(inputRate) || inputRate <= 0 || !Number.isFinite(outputRate) || outputRate <= 0) {
      throw new RangeError('sample rates must be positive')
    }
    this.samples = new Float32Array(capacitySamples)
    this.hasStarted = prerollSamples === 0
    this.currentPreroll = prerollSamples
  }

  get bufferedSamples(): number {
    return this.size
  }

  get started(): boolean {
    return this.hasStarted
  }

  /**
   * S8-17: チャンク境界をまたいで位相が連続するリサンプル。前チャンクの末尾1サンプルを
   * 持ち越して補間し、境界の時間跳び(周期的クリック)を作らない。末尾1入力サンプル
   * ぶんの出力は次チャンクへ持ち越される(24kHzで約42µs。ストリームでは無視できる)
   */
  private resampleChunk(input: Float32Array): Float32Array {
    if (this.inputRate === this.outputRate) return input
    if (input.length === 0) return new Float32Array()
    const extLength = input.length + (this.hasResamplePrev ? 1 : 0)
    const ext = new Float32Array(extLength)
    let base = 0
    if (this.hasResamplePrev) {
      ext[0] = this.resamplePrev
      base = 1
    }
    ext.set(input, base)
    const step = this.inputRate / this.outputRate
    const out: number[] = []
    let pos = this.resamplePos
    while (Math.floor(pos) + 1 <= extLength - 1) {
      const left = Math.floor(pos)
      const fraction = pos - left
      out.push(ext[left] + (ext[left + 1] - ext[left]) * fraction)
      pos += step
    }
    this.resamplePos = pos - (extLength - 1)
    this.resamplePrev = ext[extLength - 1]
    this.hasResamplePrev = true
    return Float32Array.from(out)
  }

  push(input: Float32Array): void {
    const chunk = this.resampleChunk(input)
    for (let offset = Math.max(0, chunk.length - this.capacitySamples); offset < chunk.length; offset++) {
      if (this.size === this.capacitySamples) {
        this.readIndex = (this.readIndex + 1) % this.capacitySamples
        this.size--
      }
      this.samples[this.writeIndex] = chunk[offset]
      this.writeIndex = (this.writeIndex + 1) % this.capacitySamples
      this.size++
    }
  }

  pull(frameCount: number): Float32Array {
    if (!Number.isInteger(frameCount) || frameCount < 0) {
      throw new RangeError('frameCount must be a non-negative integer')
    }
    const output = new Float32Array(frameCount)
    // S8-14(v3): 出力クロックはプリロール待機中も進める(worklet本体のprocess()と同じ。
    // 進めないと「静かな期間」の判定が止まり、escalateの減衰が効かない)
    this.outputClock += frameCount
    if (!this.hasStarted) {
      if (this.size < this.currentPreroll) return output
      this.hasStarted = true
      this.emptyRunSamples = 0
    }
    const emptyRunAtEntry = this.emptyRunSamples
    const readable = Math.min(frameCount, this.size)
    for (let i = 0; i < readable; i++) {
      output[i] = this.samples[this.readIndex]
      this.readIndex = (this.readIndex + 1) % this.capacitySamples
    }
    this.size -= readable
    this.playedSamples += readable
    // S8-4改3: フレーズ再生中の欠落を観測する。短い欠落=アンダーラン(計数のみ)、
    // 一定以上続いたらフレーズ終端とみなし、次フレーズは再プリロールしてから出す
    if (readable > 0 && this.emptyRunSamples > 0) {
      this.underruns += 1
      this.emptyRunSamples = 0
    }
    // S8-17: ギャップ境界のデクリック。復帰フレームは先頭をランプアップ、
    // フレーム内でギャップが始まる場合は末尾をランプダウンして無音へ入る
    if (readable > 0 && this.declickRampSamples > 0) {
      if (emptyRunAtEntry > 0 || this.pendingFadeIn) {
        const rampIn = Math.min(readable, this.declickRampSamples)
        for (let k = 0; k < rampIn; k++) output[k] *= (k + 1) / rampIn
      }
      this.pendingFadeIn = false
      if (readable < frameCount) {
        const rampOut = Math.min(readable, this.declickRampSamples)
        for (let k = 0; k < rampOut; k++) {
          output[readable - rampOut + k] *= (rampOut - 1 - k) / rampOut
        }
      }
    }
    if (readable < frameCount) {
      this.emptyRunSamples += frameCount - readable
      if (this.emptyRunSamples >= this.rebufferAfterSamples) {
        this.hasStarted = false
        // S8-14(v3): 枯渇がescalate窓内に連続したら安全マージンを2倍(上限あり)、
        // 静穏後は基本値へ(文間=速い再開、ジッタ区間=厚いバッファ)
        if (this.outputClock - this.lastRebufferAt <= this.escalateWindowSamples) {
          this.currentPreroll = Math.min(
            this.rePrerollMaxSamples,
            Math.max(this.rePrerollSamples, this.currentPreroll * 2)
          )
        } else {
          this.currentPreroll = this.rePrerollSamples
        }
        this.lastRebufferAt = this.outputClock
        this.rebuffers += 1
        this.emptyRunSamples = 0
        // S8-17: 再プリロール明けの最初の出力もランプアップで受ける
        this.pendingFadeIn = true
      }
    }
    this.observeActivity(readable, frameCount)
    return output
  }

  /** テスト観測用: 現在待機中のプリロール量(S8-14 v3の適応検証) */
  get currentPrerollSamples(): number {
    return this.currentPreroll
  }

  /** worklet observeActivityのミラー(S15-3): 実出力→ON、hangover超の無出力→OFF */
  private observeActivity(readable: number, frameCount: number): void {
    if (readable > 0) {
      this.inactiveRunSamples = 0
      if (!this.playing) {
        this.playing = true
        this.activityTransitions += 1
      }
      return
    }
    if (!this.playing) return
    this.inactiveRunSamples += frameCount
    if (this.inactiveRunSamples >= this.activityHangoverSamples) {
      this.playing = false
      this.activityTransitions += 1
    }
  }
}

interface StreamPlayer {
  context: AudioContext
  node: AudioWorkletNode
  aiGain: GainNode
  muteGain: GainNode
  routedToMeeting: boolean
  closed: boolean
  ending: boolean
  notifyOnDrained: boolean
  receivedAudio: boolean
}

/** S14: workletへ投入したチャンク数の累計(FlowMonitorのrenderer報告用) */
let workletPushedCount = 0
/** S14拡張: 投入サンプルの累計ピーク(0のままなら「無音データを再生していた」ことが確定する) */
let workletPushPeak = 0
let workletUnderruns = 0
let workletRebuffers = 0
let baseUnderruns = 0
let baseRebuffers = 0
/** S15-1: workletからの再生位置報告(出力レート基準サンプル数・単調増加) */
let workletPlayedSamples = 0
/** S15-3: AI訳が実際に鳴っているか(ダッキングの現在状態) */
let workletPlaying = false
/** ダッキング遷移回数(実機確認・E2Eの機械検証用) */
let duckTransitions = 0

/** S8-4改3: フレーズ途中の欠落(underruns)と再プリロール回数(rebuffers)の累計 */
export function getWorkletAudioStats(): {
  underruns: number
  rebuffers: number
  pushPeak: number
  routed: boolean | null
  playedSamples: number
  outputRate: number
  playing: boolean
  duckTransitions: number
} {
  return {
    underruns: workletUnderruns,
    rebuffers: workletRebuffers,
    // S14拡張: 投入サンプルの累計ピーク(無音データの投入と経路不成立を切り分ける)
    pushPeak: workletPushPeak,
    routed: player && !player.closed ? player.routedToMeeting : null,
    playedSamples: workletPlayedSamples,
    outputRate: player && !player.closed ? player.context.sampleRate : 0,
    playing: workletPlaying,
    duckTransitions
  }
}

export function getWorkletPushedCount(): number {
  return workletPushedCount
}

/**
 * S9-6拡張v3: JIDO_DEBUG時のみtrue(App.tsxがstatus.debugAudioCaptureで設定)。
 * ONの間、workletの出力タップ(=仮想マイクへ注入したAI枝の実信号)をmainへ送りWAV保存する
 */
let debugTxEnabled = false

export function setDebugTxCapture(on: boolean): void {
  debugTxEnabled = on
  if (player && !player.closed) {
    player.node.port.postMessage({ type: 'tap', enabled: on })
  }
}

let player: StreamPlayer | null = null
let initing: Promise<StreamPlayer> | null = null
let lastDoneAt: number | null = null
let streamGeneration = 0
let speakStreamCallbacks: { onDrained?: () => void } = {}
/** S8-5(v2): graceful end後のworkletドレイン完了をmainへ通知する。 */
export function setSpeakStreamCallbacks(cb: { onDrained?: () => void }): void {
  speakStreamCallbacks = cb
}

function closePlayer(current: StreamPlayer): void {
  if (current.closed) return
  current.closed = true
  current.node.disconnect()
  current.aiGain.disconnect()
  current.muteGain.disconnect()
  void current.context.close()
}

async function createPlayer(): Promise<StreamPlayer> {
  // sampleRateを指定せず、setSinkId先(仮想マイク)のネイティブレートで開く。
  const context = new AudioContext({ latencyHint: 'interactive' })
  try {
    // S7-13: パッケージ版はfile://読み込みのため絶対パス不可(capture.ts同様)。ページ相対で解決する
    // (documentガードはテスト環境=node向け。実rendererでは常にbaseURIを使う)
    const base = typeof document === 'undefined' ? 'file:///' : document.baseURI
    await context.audioWorklet.addModule(new URL('worklets/pcm-stream-player.js', base).href)
    const sink = await findVirtualMic()
    let routedToMeeting = false
    if (sink) {
      try {
        await context.setSinkId(sink)
        routedToMeeting = true
      } catch {
        // 仮想マイクが消えた等の競合時は既定出力で継続し、呼び出し側へ経路不成立を通知する。
      }
    }
    const outputRate = context.sampleRate
    const node = new AudioWorkletNode(context, 'pcm-stream-player', {
      outputChannelCount: [1],
      processorOptions: {
        inputRate: INPUT_SAMPLE_RATE,
        capacitySamples: Math.round(outputRate * RING_CAPACITY_SECONDS),
        prerollSamples: Math.round((outputRate * SPEAK_REALTIME_PREROLL_MS) / 1000),
        rePrerollSamples: Math.round((outputRate * SPEAK_REALTIME_REPREROLL_MS) / 1000),
        rebufferAfterSamples: Math.round((outputRate * SPEAK_REBUFFER_AFTER_MS) / 1000),
        activityHangoverSamples: Math.round((outputRate * SPEAK_DUCK_HANGOVER_MS) / 1000),
        // S8-14(v3): 適応再プリロール
        rePrerollMaxSamples: Math.round((outputRate * SPEAK_REPREROLL_MAX_MS) / 1000),
        escalateWindowSamples: Math.round((outputRate * SPEAK_REPREROLL_ESCALATE_WINDOW_MS) / 1000),
        // S8-17: ギャップ境界のデクリック
        declickRampSamples: Math.round((outputRate * SPEAK_DECLICK_RAMP_MS) / 1000)
      }
    })
    // R19(v4): 送出はAI訳のみ(EpiAgent準拠)。原声ミックス廃止に伴いゲインは1固定
    const aiGain = context.createGain()
    aiGain.gain.value = 1
    // 仮想マイクへ経路確立できない場合もworkletは消費し続け、最終段だけを無音化する。
    const muteGain = context.createGain()
    muteGain.gain.value = routedToMeeting ? 1 : 0
    const current: StreamPlayer = {
      context,
      node,
      aiGain,
      muteGain,
      routedToMeeting,
      closed: false,
      ending: false,
      notifyOnDrained: false,
      receivedAudio: false
    }
    // S15-1: 再生位置はストリーム(プレイヤー)相対。新プレイヤーでリセットする
    workletPlayedSamples = 0
    workletPlaying = false
    // S9-6拡張v3: デバッグ中は注入信号タップを最初から有効化(後からのON/OFFも反映される)
    if (debugTxEnabled) node.port.postMessage({ type: 'tap', enabled: true })
    node.port.onmessage = (
      event: MessageEvent<{
        type?: string
        underruns?: number
        rebuffers?: number
        playedSamples?: number
        pushedSamples?: number
        playing?: boolean
        active?: boolean
        samples?: Float32Array
      }>
    ) => {
      if (event.data?.type === 'tap') {
        if (debugTxEnabled && event.data.samples instanceof Float32Array) {
          window.cockpit?.sendDebugTxAudio?.(encodeTapFrame(event.data.samples, outputRate))
        }
        return
      }
      if (event.data?.type === 'stats') {
        // S8-4改3/S14: 途切れの機械検知用カウンタ(セッション跨ぎの累計)
        workletUnderruns = baseUnderruns + (event.data.underruns ?? 0)
        workletRebuffers = baseRebuffers + (event.data.rebuffers ?? 0)
        return
      }
      if (event.data?.type === 'position') {
        // S15-1: 単調性は受信側でも保証(後退報告は無視)
        const played = Number(event.data.playedSamples ?? 0)
        if (played > workletPlayedSamples) workletPlayedSamples = played
        workletPlaying = event.data.playing === true
        return
      }
      if (event.data?.type === 'activity') {
        // R19(v4): 原声ミックス廃止によりダッキング対象は消滅。再生活動の統計のみ保持
        workletPlaying = event.data.active === true
        duckTransitions += 1
        return
      }
      if (event.data?.type !== 'drained') return
      baseUnderruns = workletUnderruns
      baseRebuffers = workletRebuffers
      if (player === current) player = null
      const notify = current.notifyOnDrained
      closePlayer(current)
      if (notify) speakStreamCallbacks.onDrained?.()
    }
    node.connect(aiGain).connect(muteGain).connect(context.destination)
    if (!routedToMeeting) {
      // S7-16: 起動直後は仮想マイクのラベルが未解決なことがある。無音のまま固着させず、
      // プレイヤー存命中は解決を再試行して途中から経路を確立する(成功時にミュート解除)
      const retrySink = async (attempt: number): Promise<void> => {
        if (current.closed || current.routedToMeeting || attempt > 10) return
        const late = await findVirtualMic()
        if (current.closed || current.routedToMeeting) return
        if (late) {
          try {
            await context.setSinkId(late)
            current.routedToMeeting = true
            current.muteGain.gain.value = 1
            return
          } catch {
            // 仮想マイクが本当に不在(ドライバ未導入)なら次の試行も失敗し、上限で打ち切る
          }
        }
        setTimeout(() => void retrySink(attempt + 1), 1000)
      }
      setTimeout(() => void retrySink(1), 1000)
    }
    return current
  } catch (error) {
    void context.close()
    throw error
  }
}

async function ensurePlayer(): Promise<StreamPlayer> {
  if (player && !player.closed && !player.ending) return player
  if (!initing) {
    initing = createPlayer().then(
      (created) => {
        player = created
        initing = null
        return created
      },
      (error: unknown) => {
        initing = null
        throw error
      }
    )
  }
  return initing
}

/**
 * チャンク投入の結果。`accepted=false`は「破棄した」(done直後の遅延到着・世代交代等)で
 * あって経路異常ではない。経路警告(⚠︎相手に未送出)の判定は accepted のときの
 * routedToMeeting だけを見ること(破棄をfalse扱いすると誤警告になる実地バグがあった)。
 */
export interface SpeakChunkResult {
  accepted: boolean
  routedToMeeting: boolean
}

export async function pushSpeakChunk(pcm: ArrayBuffer): Promise<SpeakChunkResult> {
  const input = new Int16Array(pcm)
  if (input.length === 0) {
    return { accepted: false, routedToMeeting: player?.routedToMeeting ?? false }
  }

  const now = Date.now()
  if (!shouldAcceptSpeakChunk(lastDoneAt, now)) return { accepted: false, routedToMeeting: false }
  const generation = streamGeneration
  const current = await ensurePlayer()
  if (generation !== streamGeneration || current.closed || current.ending) {
    return { accepted: false, routedToMeeting: false }
  }
  if (current.context.state === 'suspended') {
    await current.context.resume().catch(() => undefined)
  }
  const samples = new Float32Array(input.length)
  for (let i = 0; i < input.length; i++) {
    samples[i] = input[i] / 32768
    const a = Math.abs(samples[i])
    if (a > workletPushPeak) workletPushPeak = a
  }
  current.receivedAudio = true
  current.node.port.postMessage({ type: 'push', samples }, [samples.buffer])
  workletPushedCount += 1
  return { accepted: true, routedToMeeting: current.routedToMeeting }
}


/** abort=trueは即停止。doneはworklet内の残量を再生しきってから閉じる。 */
export function endSpeakStream(abort: boolean): void {
  lastDoneAt = Date.now()
  streamGeneration++

  const finish = (current: StreamPlayer): void => {
    if (current.closed || current.ending) return
    current.ending = true
    current.notifyOnDrained = !abort
    if (player === current) player = null
    if (abort) {
      closePlayer(current)
      return
    }
    current.node.port.postMessage({ type: 'end' })
    if (current.context.state === 'suspended') {
      void current.context.resume().catch(() => closePlayer(current))
    }
  }

  if (player) {
    finish(player)
    return
  }
  // 最初のチャンク/マイク接続とworklet初期化が競合してもendを届ける。
  if (initing) void initing.then(finish, () => undefined)
}
