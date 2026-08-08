import type { SpeakState } from './types'

export type SpeakPhase = SpeakState['phase']

export const FORCE_RESUME_AFTER_MS = 30_000
/** S8-4改: main設定とrenderer再生処理が共有する初回プリロール(実地判断で1〜2秒帯。短いと到着ジッタで途切れる)。 */
export const SPEAK_REALTIME_PREROLL_MS = 1500
/**
 * S8-14(v3): 適応再プリロール。realtime APIは翻訳音声をほぼ等倍速で送るため、
 * リングは常に「到着≈消費」のギリギリ運転になりジッタが即枯渇になる。
 * 固定値は「文間の増幅(大きい値)」と「文中の穴(小さい値)」のトレードオフに
 * なるため(v2の400ms固定は文中0.3〜0.8sの穴を23個/86s発生させた=実測)、
 * 基本400msから、枯渇がescalate窓内に連続するたび2倍(上限1600ms)へ拡大し、
 * 静かな期間が続けば基本値へ戻す
 */
export const SPEAK_REALTIME_REPREROLL_MS = 400
export const SPEAK_REPREROLL_MAX_MS = 1600
export const SPEAK_REPREROLL_ESCALATE_WINDOW_MS = 5_000
/** S8-4改3: この長さの連続無音出力で「フレーズ終端」とみなし再プリロールへ入る。 */
export const SPEAK_REBUFFER_AFTER_MS = 250
/** S8-7: rendererとmain configが共有する同時通訳ミックス設定。 */
export const SPEAK_MIX_ORIGINAL_VOICE_GAIN = 0.25
/**
 * S8-7(v3): Chromium AECは同一rendererの再生音(原声ミックス)を参照して生声を
 * 自己相殺するため無効にする。相手声のスピーカー回り込みは会議アプリ側のAECが除去する。
 */
export const SPEAK_MIX_AEC = false
/** S8-7(v4): 生声ミックスの前置ブースト。後段のコンプレッサでピークを整える。
 * 入力はVPIO(AGC込み)ストリームの共有(S7-10 v2)前提の控えめな値 */
export const SPEAK_MIX_BOOST = 3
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
 * R22-2/INV-4: 動的ダッキング。AI訳音声が実際に鳴っている区間のみ原声を下げる。
 * 判定はworkletのactivity通知(実再生ベース。hangoverは worklet 側)。
 * duckedRatioはoriginalGainへの乗算比(既定0.25×0.4=実効0.10)。
 */
export const SPEAK_DUCK_RATIO = 0.4
export const SPEAK_DUCK_ATTACK_SEC = 0.06
export const SPEAK_DUCK_RELEASE_SEC = 0.3
export const SPEAK_DUCK_HANGOVER_MS = 150

/** Listen中にマイクから実質無音しか届かない状態を検知する(退行・設定ミスの即時可視化)。 */
export class SilentInputDetector {
  private silentMs = 0
  private fired = false

  constructor(
    private readonly thresholdRms = SILENT_INPUT_RMS,
    private readonly windowMs = SILENT_INPUT_WINDOW_MS
  ) {}

  /** frameRmsはint16スケール。戻り値trueのとき警告を一度だけ発火する */
  observe(frameRms: number, frameMs: number): boolean {
    if (frameRms >= this.thresholdRms) {
      this.silentMs = 0
      return false
    }
    this.silentMs += frameMs
    if (!this.fired && this.silentMs >= this.windowMs) {
      this.fired = true
      return true
    }
    return false
  }

  reset(): void {
    this.silentMs = 0
    this.fired = false
  }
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
 */
export function forceResumeLimitMs(phase: SpeakPhase): number {
  return phase === 'recording' ? 125_000 : FORCE_RESUME_AFTER_MS
}

export interface MicFrameRoute {
  /** Speak(通訳モード)STTへ流す */
  toSpeak: boolean
  /** Listenのme(自分の常時書き起こし)STTへ流す */
  toMe: boolean
}

/**
 * S7-4改2: 自分のマイクPCMフレームの振り分け。
 * - 通訳モード録音中 → Speakのみ(相手には届かない)
 * - idleかつListen中 → me書き起こし(生声は実マイク直結で相手へ届いている)
 * - live → Realtime通訳とme書き起こしの両方
 * - translating/speaking → 破棄(確定後の独り言・TTS被りを書き起こさない)
 */
export function routeMicFrame(phase: SpeakPhase, listening: boolean): MicFrameRoute {
  if (phase === 'live') return { toSpeak: true, toMe: true }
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
// 意味層のTtsEchoGuard(src/shared/echoGuard.ts)が破棄する。

/**
 * S4-5: 通訳モードの言語ゲート。エコキャン(S6-6)をすり抜けて混入した相手の声を、
 * STTの言語自動判定で弾く二重防壁。判定なし(短い発話等)は取りこぼし防止のため受理する
 */
export function acceptInterpreterUtterance(
  detected: string | undefined,
  myLang: 'ja' | 'en' | 'zh'
): boolean {
  return detected === undefined || detected === myLang
}

/**
 * S7-4改2: 自分のマイクをキャプチャすべきか(renderer側の判定)。
 * idleのListen(me書き起こし)、recording(Speak入力)、live(両方)で開く。
 * translating/speaking中はgetUserMedia自体を閉じ、macOSのボイスプロセッシングが
 * AI音声をダッキングする要因を除く。
 */
export function myMicCaptureActive(listening: boolean, phase: SpeakPhase): boolean {
  return (listening && phase === 'idle') || phase === 'recording' || phase === 'live'
}
