import type { SpeakState } from './types'

export type SpeakPhase = SpeakState['phase']

export const FORCE_RESUME_AFTER_MS = 30_000
/** S8-4改: main設定とrenderer再生処理が共有する初回プリロール。 */
export const SPEAK_REALTIME_PREROLL_MS = 700
/** S8-4改3: フレーズ間でリングが空になったら再プリロールする(バースト到着のジッタ吸収)。 */
export const SPEAK_REALTIME_REPREROLL_MS = 400
/** S8-4改3: この長さの連続無音出力で「フレーズ終端」とみなし再プリロールへ入る。 */
export const SPEAK_REBUFFER_AFTER_MS = 250
/** S8-7: rendererとmain configが共有する同時通訳ミックス設定。 */
export const SPEAK_MIX_ORIGINAL_VOICE_GAIN = 0.25
/**
 * S8-7(v3): Chromium AECは同一rendererの再生音(原声ミックス)を参照して生声を
 * 自己相殺するため無効にする。相手声のスピーカー回り込みは会議アプリ側のAECが除去する。
 */
export const SPEAK_MIX_AEC = false
/** S8-7(v4): 生声ミックスの前置ブースト。BT/VPIO経由の小信号(実測ピーク約-40dB)を
 * 可聴域へ引き上げ、後段のコンプレッサでピークを整える(素の0.25倍では相手のゲートに消える) */
export const SPEAK_MIX_BOOST = 8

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

/**
 * S4-2(改): 相手チャンネル(会議音声)の取込停止はTTS発話中のみ。
 * TTSモニタ音声が会議チャンネルへ回り込むのを防ぐ。通訳モード録音中も相手の書き起こしは止めない。
 */
export function remoteIngestPaused(phase: SpeakPhase): boolean {
  return phase === 'speaking'
}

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
