import type { SpeakState } from './types'

export type SpeakPhase = SpeakState['phase']

export const FORCE_RESUME_AFTER_MS = 30_000

/** R10: 取込停止が上限を超えたかを副作用なしで判定する。 */
export function shouldForceResume(pausedSinceMs: number | null, nowMs: number): boolean {
  return pausedSinceMs !== null && nowMs >= pausedSinceMs && nowMs - pausedSinceMs >= FORCE_RESUME_AFTER_MS
}

export interface MicFrameRoute {
  /** Speak(通訳モード)STTへ流す */
  toSpeak: boolean
  /** Listenのme(自分の常時書き起こし)STTへ流す */
  toMe: boolean
}

/**
 * S7-4: 自分のマイクPCMフレームの振り分け。
 * - 通訳モード録音中 → Speakのみ(相手には届かない)
 * - idleかつListen中 → me書き起こし(生声は実マイク直結で相手へ届いている)
 * - translating/speaking → 破棄(確定後の独り言・TTS被りを書き起こさない)
 */
export function routeMicFrame(phase: SpeakPhase, listening: boolean): MicFrameRoute {
  if (phase === 'recording') return { toSpeak: true, toMe: false }
  if (phase === 'idle' && listening) return { toSpeak: false, toMe: true }
  return { toSpeak: false, toMe: false }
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
  detected: 'ja' | 'en' | 'zh' | undefined,
  myLang: 'ja' | 'en' | 'zh'
): boolean {
  return detected === undefined || detected === myLang
}

/**
 * S7-1(v3): 自分のマイクを常時キャプチャすべきか(renderer側の判定)。
 * タップ方式では会議音声はシステム出力タップ由来のため、マイクと重複しない。
 * Listen中は全フェーズで維持(フレームの行き先はrouteMicFrame)。
 */
export function myMicCaptureActive(listening: boolean, phase: SpeakPhase): boolean {
  return listening || phase === 'recording'
}
