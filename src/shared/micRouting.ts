import type { Lang, SpeakState } from './types'
import { normalizeLang } from './langs'

export type SpeakPhase = SpeakState['phase']

export const FORCE_RESUME_AFTER_MS = 30_000
/**
 * S8-14(v4): 再生プリロールはEpiAgent準拠の固定300ms(v8。docs/DESIGN-SENDSIDE-V8.md)。
 * v3の適応拡大(400→1600ms)は枯渇のたびに待ちを増幅し、simulのTTS片ギャップ
 * (実測300〜700ms)を体感2秒級へ悪化させた。EpiAgentは固定300ms再プライムで
 * 実績があり、「途切れは短く頻繁に」の側へ倒す(旧1〜2秒指示は入力品質が壊れて
 * いた時代の対処のため置換。2026-08-08ユーザー承認=EpiAgent完全準拠方針)
 * S33-4b: 消費者はmainのネイティブ再生(audio-play --stream)。v3適応拡大の残骸
 * (REPREROLL_MAX/ESCALATE_WINDOW。v4でmax==baseに固定され数学的に不活性だった)は
 * ヘルパー移植時に撤去した。適応拡大を再導入する場合はaudio-play側へescalate窓ごと移植する
 */
export const SPEAK_REALTIME_PREROLL_MS = 300
export const SPEAK_REALTIME_REPREROLL_MS = 300
/** S8-4改3: この長さの連続無音出力で「フレーズ終端」とみなし再プリロールへ入る。 */
export const SPEAK_REBUFFER_AFTER_MS = 250
/** S8-17: 途切れ境界のデクリック(ギャップ前後のフェード長)。プリロールと違い遅延を増やさない */
export const SPEAK_DECLICK_RAMP_MS = 3
/** マイク無音警告(製品機能): この閾値未満(int16 RMS)が窓時間続いたら一度だけ通知 */
export const SILENT_INPUT_RMS = 120
export const SILENT_INPUT_WINDOW_MS = 15_000
/**
 * S7-18: 「デバイスが死んでいる」判定(自動フェイルオーバーの発火条件)。
 * S7-11の警告閾値(120)より大幅に厳しく「デジタル無音」だけを対象にする:
 * 生きたマイクはVPIOのノイズ抑制下でも微小な床ノイズを返すが、BT(HFP)マイクを
 * 会議アプリが占有している場合等は完全なゼロサンプルが続く(実地 2026-08-07)。
 * 「ユーザーが黙っているだけ」での誤切替を防ぐため、閾値は環境音より下に置く
 */
export const DEAD_INPUT_RMS = 5
export const DEAD_INPUT_WINDOW_MS = 10_000
/**
 * ネイティブ再生のactivity通知(実再生ベース)のハングオーバー。再生位置ハイライト(S15)と
 * 再生活動統計に使う。旧ダッキング機構(R22-2)は原声ミックス廃止(R19v4)と共に撤去。
 * S33-4b: 消費者はrenderer workletからaudio-play --streamへ移設(意味論は同じ)
 */
export const SPEAK_DUCK_HANGOVER_MS = 150

/**
 * 取込chから実質無音しか届かない状態の検知(退行・設定ミス・権限拒否の即時可視化)。
 *
 * S40-1(AP-26): **窓ごとに再発火**し、音が戻ったら`recovered`を返す。
 * v1は「一度だけ発火」だったため、(1)自己修復が1回で打ち切られ、
 * (2)固着したまま無通知になり、(3)復帰しても警告表示が消えなかった
 * (2026-08-20の実地事故: 15分間ゼロサンプルのまま切替も通知もされず、
 * 相手ch側は自然な沈黙で出た警告が会議終了まで画面に残った)。
 */
export type SilentInputEvent = 'silent' | 'recovered'

export class SilentInputDetector {
  private silentMs = 0
  private silent = false

  constructor(
    private readonly thresholdRms = SILENT_INPUT_RMS,
    private readonly windowMs = SILENT_INPUT_WINDOW_MS
  ) {}

  /**
   * frameRmsはint16スケール。
   * @returns `silent`=無音窓に到達(無音が続く限り窓ごとに再送) / `recovered`=無音判定から復帰 / null=変化なし
   */
  observe(frameRms: number, frameMs: number): SilentInputEvent | null {
    if (frameRms >= this.thresholdRms) {
      this.silentMs = 0
      if (!this.silent) return null
      this.silent = false
      return 'recovered'
    }
    this.silentMs += frameMs
    if (this.silentMs < this.windowMs) return null
    this.silentMs = 0
    this.silent = true
    return 'silent'
  }

  /** いま無音判定中か(通知の重複抑制・回復通知の判断に使う) */
  isSilent(): boolean {
    return this.silent
  }

  reset(): void {
    this.silentMs = 0
    this.silent = false
  }
}

/**
 * S7-8/R10: me取込の停止起点。停止が継続していてもフェーズが変われば、そのフェーズの
 * 上限を丸ごと使えるよう遷移時刻から測り直す。同一フェーズの再通知では起点を動かさない。
 */
export function pauseStart(
  current: number | null,
  paused: boolean,
  previousPhase: SpeakPhase,
  phase: SpeakPhase,
  nowMs: number
): number | null {
  if (!paused) return null
  return current === null || previousPhase !== phase ? nowMs : current
}

/** R10: 取込停止が上限を超えたかを副作用なしで判定する。 */
export function shouldForceResume(
  pausedSinceMs: number | null,
  nowMs: number,
  limitMs = FORCE_RESUME_AFTER_MS
): boolean {
  return pausedSinceMs !== null && nowMs >= pausedSinceMs && nowMs - pausedSinceMs >= limitMs
}

/**
 * R10: フェーズ別の強制復帰上限。正常系ではspeak.ts側のフェーズウォッチドッグが先に働くため、
 * ここはその保険として各フェーズの最大滞留時間(recording=120s)より長く待つ。
 * S17-8(v9): live中のme取込停止は設計上の常態(me記録=S-Tのtranscript購読)なので
 * 対象外。強制復帰させると既定入力=仮想マイクのミックス(AI訳含む)をme-whisperが拾いログを汚染する
 */
export function forceResumeLimitMs(phase: SpeakPhase): number {
  if (phase === 'live') return Number.POSITIVE_INFINITY
  return phase === 'recording' ? 125_000 : FORCE_RESUME_AFTER_MS
}

export interface MicFrameRoute {
  /** Speak(通訳モード)STTへ流す */
  toSpeak: boolean
  /** Listenのme(自分の常時書き起こし)STTへ流す */
  toMe: boolean
}

/**
 * S7-4改4: 自分のマイクPCMフレームの振り分け(振り分け規則は改3から不変。
 * S33-4aで源がrenderer IPCフレーム→mainのネイティブ取込セッションへ変わった)。
 * - 通訳モード録音中 → Speakのみ(相手には届かない)
 * - idleかつListen中 → me書き起こし(生声は実マイク直結で相手へ届いている)
 * - live → どこへも流さない(S-V=native取込、me記録=S-Tのセッションtranscript)
 * - translating/speaking → 破棄(確定後の独り言・TTS被りを書き起こさない)
 */
export function routeMicFrame(phase: SpeakPhase, listening: boolean): MicFrameRoute {
  if (phase === 'live') return { toSpeak: false, toMe: false }
  if (phase === 'recording') return { toSpeak: true, toMe: false }
  if (phase === 'idle' && listening) return { toSpeak: false, toMe: true }
  return { toSpeak: false, toMe: false }
}

/** S8-9: recording中に受信したRealtime翻訳音声は送出せずバッファする(逐次通訳のオーバーラップ禁止) */
export function holdRealtimeAudio(phase: SpeakPhase): boolean {
  return phase === 'recording'
}

// S4-2(v3): 旧`remoteIngestPaused`(speaking中の相手ch破棄)は撤廃した。
// 相手チャンネルはいかなるフェーズでも取り込み続け(R21)、自TTSの回り込みは
// 意味層のLogArbiter(src/shared/logArbiter.ts)が破棄する。

/**
 * S4-5: 通訳モードの言語ゲート。エコキャン(S6-6)をすり抜けて混入した相手の声を、
 * STTの言語自動判定で弾く二重防壁。判定なし(短い発話等)は取りこぼし防止のため受理する
 */
export function acceptInterpreterUtterance(
  detected: string | undefined,
  myLang: Lang
): boolean {
  const normalized = normalizeLang(detected)
  return normalized === undefined || normalized === myLang
}

/**
 * S7-4改4: 自分のマイクをキャプチャすべきか(S33-4a以降はmainのMicSessionControllerが
 * 取込セッションの区間判定に使う。旧: rendererのgetUserMedia開閉判定)。
 * idleのListen(me書き起こし)、recording(Speak入力)、live(将来用途)で開く。
 * liveフレームはrouteMicFrameでListen/Speakのどちらにも投入しない。
 * translating/speaking中は取込セッション自体を止め、macOSのボイスプロセッシングが
 * AI音声をダッキングする要因を除く(S7-4の意味論はネイティブ化後も維持)。
 */
export function myMicCaptureActive(listening: boolean, phase: SpeakPhase): boolean {
  return (listening && phase === 'idle') || phase === 'recording' || phase === 'live'
}
