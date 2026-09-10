import type { SpeakState } from './types'

/** 通訳状態機械のフェーズ(shared/micRouting.tsと同一の導出型) */
export type SpeakPhase = SpeakState['phase']

/**
 * R10: 非idleフェーズの最大滞留時間表。値はmain側のconfig(config.speak.phaseTimeoutMs)が
 * 持ち、この純ロジック層は表を引数で受ける(config非依存)。
 */
export interface PhaseTimeoutTable {
  recording: number
  translating: number
  speaking: number
}

/**
 * R10: フェーズごとの最大滞留時間。既知のTTS尺には再生余裕(speakingGraceMs)を加える。
 * idle/liveはウォッチドッグ対象外(null)。main側(src/main/speak.ts)が
 * configの表を部分適用した同名関数をre-exportする。
 */
export function phaseTimeoutMs(
  phase: SpeakPhase,
  table: PhaseTimeoutTable,
  speakingGraceMs: number,
  ttsDurationMs?: number
): number | null {
  if (phase === 'idle' || phase === 'live') return null
  if (phase !== 'speaking' || ttsDurationMs === undefined || !Number.isFinite(ttsDurationMs)) {
    return table[phase]
  }
  // v2: 既知尺がある場合は「尺+余裕」をそのまま使う(capしない)。
  // 旧Math.min(30s, …)は30秒超のrealtime訳を再生途中でウォッチドッグが切断していた(実地 2026-08-07)
  return Math.max(0, ttsDurationMs) + speakingGraceMs
}
