/**
 * S14: 音声流量の自己監視(ARCHITECTURE §12a-4)。
 * 通訳経路のホップ別カウンタのスナップショット列から「上流は流れているのに
 * 下流が止まっている」区間を検出する純ロジック。Date.now()は使わずatMsで判定する。
 */

export interface FlowSnapshot {
  atMs: number
  /** main: speak.pushAudio 受領数(recording/live中) */
  micFramesIn: number
  /**
   * S14-2(v2): 有声(RMS>閾値)のマイクフレーム数。gate-blocked判定はこちらを使う。
   * 旧v1は全フレーム数と比較していたため、ユーザーが黙っている正当な無音保留を
   * 「堰き止め」と誤判定し、ゲートを永久バイパスへ倒していた(実地 2026-08-08)
   */
  voicedFramesIn: number
  /** main: SilenceGate通過数(recording中はmicと同値) */
  gateFramesOut: number
  /** main: Realtime翻訳音声の受信バイト */
  rtAudioBytesIn: number
  /**
   * S33-4b: ネイティブ再生(audio-play)へ受け付けた音声チャンク数。
   * 旧 rendererChunksOut(SPEAK_AUDIO_CHUNK送出)+workletPushed(renderer報告)の後継:
   * 再生がmain所有になりホップが1つに畳まれた。経路未確立(仮想マイク不在)でも
   * 受領は数える(旧ミュートworkletが消費していたのと同じ意味論=誤検知防止)
   */
  playerChunksOut: number
  /** liveでは保留への受領ではなく、ネイティブの実排水進捗で停滞を判定する。 */
  playerPlayedFrames?: number
}

export type FlowIssue = 'mic-stalled' | 'gate-blocked' | 'playback-stalled'

const COUNTER_KEYS = [
  'micFramesIn',
  'voicedFramesIn',
  'gateFramesOut',
  'rtAudioBytesIn',
  'playerChunksOut'
] as const

type CounterKey = (typeof COUNTER_KEYS)[number]

const MIC_STALL_MS = 5_000
const GATE_STALL_MS = 8_000
const PLAYBACK_STALL_MS = 5_000

/**
 * 発火規則(S14-2。各issueはreset()まで1回だけ):
 * - mic-stalled: 全カウンタが5秒間増えていない(=経路全体が無入力)
 * - gate-blocked: micは増えたのにSilenceGate出力が8秒増えていない
 * - playback-stalled: 翻訳音声は受信しているのに実排水(live。未指定なら受領)が5秒増えていない
 */
export class FlowMonitor {
  private last: FlowSnapshot | null = null
  private lastIncreaseAt: Record<CounterKey, number> = {
    micFramesIn: 0,
    voicedFramesIn: 0,
    gateFramesOut: 0,
    rtAudioBytesIn: 0,
    playerChunksOut: 0
  }
  private fired = new Set<FlowIssue>()
  private lastPlaybackProgressAt = 0

  reset(): void {
    this.last = null
    this.fired.clear()
  }

  observe(s: FlowSnapshot): FlowIssue[] {
    if (!this.last) {
      this.last = s
      this.lastPlaybackProgressAt = s.atMs
      for (const key of COUNTER_KEYS) this.lastIncreaseAt[key] = s.atMs
      return []
    }
    for (const key of COUNTER_KEYS) {
      if (s[key] > this.last[key]) this.lastIncreaseAt[key] = s.atMs
    }
    const playbackProgress = s.playerPlayedFrames !== undefined
      ? s.playerPlayedFrames > (this.last.playerPlayedFrames ?? 0)
      : s.playerChunksOut > this.last.playerChunksOut
    if (playbackProgress) this.lastPlaybackProgressAt = s.atMs
    this.last = s

    const stalledFor = (key: CounterKey): number => s.atMs - this.lastIncreaseAt[key]
    const issues: FlowIssue[] = []

    // S14-2(v2): 「話しているのに」ゲートが止まっている場合だけ発火する。
    // 無音フレームの継続はゲートの正当な保留であり堰き止めではない
    if (
      stalledFor('gateFramesOut') >= GATE_STALL_MS &&
      this.lastIncreaseAt.voicedFramesIn > this.lastIncreaseAt.gateFramesOut
    ) {
      issues.push('gate-blocked')
    }
    if (
      s.atMs - this.lastPlaybackProgressAt >= PLAYBACK_STALL_MS &&
      this.lastIncreaseAt.rtAudioBytesIn > this.lastPlaybackProgressAt
    ) {
      issues.push('playback-stalled')
    }
    const newestIncrease = Math.max(...COUNTER_KEYS.map((key) => this.lastIncreaseAt[key]))
    if (s.atMs - newestIncrease >= MIC_STALL_MS) {
      issues.push('mic-stalled')
    }

    const fresh = issues.filter((issue) => !this.fired.has(issue))
    for (const issue of fresh) this.fired.add(issue)
    return fresh
  }
}
